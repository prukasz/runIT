#include "sys_mqtt_codec.h"

#include <string.h>

#define MQTT_REMAINING_LEN_MAX 268435455U
#define MQTT_REMAINING_LEN_MAX_BYTES 4U
#define MQTT_REMAINING_LEN_DATA_MASK 0x7FU
#define MQTT_REMAINING_LEN_CONT_BIT 0x80U
#define MQTT_REMAINING_LEN_BITS_PER_BYTE 7U
#define MQTT_CONNECT_VAR_HDR_LEN 10U
#define MQTT_CONNECT_FLAG_CLEAN_SESSION 0x02U
#define MQTT_CONNECT_FLAG_PASSWORD 0x40U
#define MQTT_CONNECT_FLAG_USERNAME 0x80U
#define MQTT_PUBLISH_RETAIN_BIT 0x01U

ERR_MODULE_DEFINE(MODULE_ID_MQTT, ERR_SYS_MQTT_MAP)

static void write_u16_be(uint8_t *dst, uint16_t val)
{
    dst[0] = (uint8_t)(val >> 8U);
    dst[1] = (uint8_t)(val & 0xFFU);
}

static uint16_t read_u16_be(const uint8_t *src)
{
    return (uint16_t)(((uint16_t)src[0] << 8U) | (uint16_t)src[1]);
}

static bool any_null_4(const void *a, const void *b, const void *c, const void *d)
{
    return a == NULL || b == NULL || c == NULL || d == NULL;
}

static size_t write_mqtt_string(uint8_t *dst, const char *str, size_t len)
{
    write_u16_be(dst, (uint16_t)len);
    if (len > 0U) {
        memcpy(&dst[2], str, len);
    }
    return 2U + len;
}

static err_h write_fixed_header(uint8_t *buf, size_t buf_sz, uint8_t header, size_t rem_len,
                                size_t *out_hdr_len)
{
    uint8_t rem_buf[MQTT_REMAINING_LEN_MAX_BYTES];
    size_t rem_sz = 0U;
    ERR_TRY(sys_mqtt_codec_encode_remaining_length(rem_buf, sizeof(rem_buf), rem_len, &rem_sz));

    size_t total_len = 1U + rem_sz + rem_len;
    if (total_len > buf_sz) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)total_len,
                       .buffer_len = (uint32_t)buf_sz);
    }

    buf[0] = header;
    memcpy(&buf[1], rem_buf, rem_sz);
    *out_hdr_len = 1U + rem_sz;
    return NULL;
}

static bool is_valid_qos_and_msg_id(sys_mqtt_qos_t qos, uint16_t msg_id)
{
    if ((unsigned int)qos > (unsigned int)SYS_MQTT_QOS_2) {
        return false;
    }
    return !(qos > SYS_MQTT_QOS_0 && msg_id == 0U);
}

static bool is_valid_publish_topic_and_payload(const char *topic, const uint8_t *payload,
                                               size_t payload_len, size_t *out_topic_len)
{
    if (topic == NULL || (payload == NULL && payload_len > 0U)) {
        return false;
    }
    size_t topic_len = strlen(topic);
    if (topic_len == 0U || topic_len > UINT16_MAX) {
        return false;
    }
    *out_topic_len = topic_len;
    return true;
}

err_h sys_mqtt_codec_encode_remaining_length(uint8_t *buf, size_t buf_sz, size_t length,
                                             size_t *out_written)
{
    if (buf == NULL || out_written == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    if (length > MQTT_REMAINING_LEN_MAX) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = 0U);
    }

    uint8_t encoded[MQTT_REMAINING_LEN_MAX_BYTES];
    size_t needed = 0U;
    size_t val = length;

    do {
        uint8_t byte = (uint8_t)(val & MQTT_REMAINING_LEN_DATA_MASK);
        val >>= MQTT_REMAINING_LEN_BITS_PER_BYTE;
        if (val > 0U) {
            byte |= MQTT_REMAINING_LEN_CONT_BIT;
        }
        encoded[needed] = byte;
        needed++;
    } while (val > 0U);

    if (needed > buf_sz) {
        return ERR_NEW(ERR_MQTT_BUFFER_FULL, .needed_len = (uint32_t)needed,
                       .buffer_len = (uint32_t)buf_sz);
    }

    for (size_t i = 0U; i < needed; i++) {
        buf[i] = encoded[i];
    }
    *out_written = needed;
    return NULL;
}

err_h sys_mqtt_codec_decode_remaining_length(const uint8_t *buf, size_t len, size_t *out_len,
                                             size_t *consumed)
{
    if (buf == NULL || out_len == NULL || consumed == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t value = 0U;
    size_t shift = 0U;
    size_t idx = 0U;

    while (idx < len && idx < MQTT_REMAINING_LEN_MAX_BYTES) {
        uint8_t byte = buf[idx];
        idx++;

        /* MQTT 3.1.1 §2.2.3: końcowe 0x00 po pierwszym bajcie oznacza niekanoniczne kodowanie. */
        if (idx > 1U && byte == 0U) {
            return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = 0U);
        }

        value |= (size_t)(byte & MQTT_REMAINING_LEN_DATA_MASK) << shift;
        if ((byte & MQTT_REMAINING_LEN_CONT_BIT) == 0U) {
            *out_len = value;
            *consumed = idx;
            return NULL;
        }
        shift += MQTT_REMAINING_LEN_BITS_PER_BYTE;
    }

    return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = 0U);
}

err_h sys_mqtt_codec_build_connect(uint8_t *buf, size_t buf_sz, const char *client_id, const char *username,
                                   const char *password, uint16_t keepalive_s, bool clean_session,
                                   size_t *out_len)
{
    if (buf == NULL || client_id == NULL || out_len == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t id_len = strlen(client_id);
    if ((id_len == 0U && !clean_session) || id_len > UINT16_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    /* A password goes only with a username (MQTT 3.1.1 §3.1.2.9). */
    size_t user_len = (username != NULL) ? strlen(username) : 0U;
    size_t pass_len = (password != NULL && user_len > 0U) ? strlen(password) : 0U;
    if (user_len > UINT16_MAX || pass_len > UINT16_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t rem_len = MQTT_CONNECT_VAR_HDR_LEN + 2U + id_len;
    rem_len += (user_len > 0U) ? 2U + user_len : 0U;
    rem_len += (pass_len > 0U) ? 2U + pass_len : 0U;
    size_t pos = 0U;
    ERR_TRY(write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_CONNECT, rem_len, &pos));

    static const uint8_t proto_hdr[7] = {0x00U, 0x04U, 'M', 'Q', 'T', 'T', 0x04U};
    memcpy(&buf[pos], proto_hdr, sizeof(proto_hdr));
    pos += sizeof(proto_hdr);
    uint8_t flags = clean_session ? MQTT_CONNECT_FLAG_CLEAN_SESSION : 0x00U;
    flags |= (user_len > 0U) ? MQTT_CONNECT_FLAG_USERNAME : 0x00U;
    flags |= (pass_len > 0U) ? MQTT_CONNECT_FLAG_PASSWORD : 0x00U;
    buf[pos++] = flags;
    write_u16_be(&buf[pos], keepalive_s);
    pos += 2U;
    pos += write_mqtt_string(&buf[pos], client_id, id_len);
    if (user_len > 0U) {
        pos += write_mqtt_string(&buf[pos], username, user_len);
    }
    if (pass_len > 0U) {
        pos += write_mqtt_string(&buf[pos], password, pass_len);
    }

    *out_len = pos;
    return NULL;
}

err_h sys_mqtt_codec_build_publish(uint8_t *buf, size_t buf_sz, const char *topic,
                                   const uint8_t *payload, size_t payload_len, sys_mqtt_qos_t qos,
                                   bool retain, uint16_t msg_id, size_t *out_len)
{
    size_t topic_len = 0U;
    if (buf == NULL || out_len == NULL || !is_valid_qos_and_msg_id(qos, msg_id) ||
        !is_valid_publish_topic_and_payload(topic, payload, payload_len, &topic_len)) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t id_sz = (qos > SYS_MQTT_QOS_0) ? 2U : 0U;
    size_t var_hdr_len = 2U + topic_len + id_sz;
    if (payload_len > MQTT_REMAINING_LEN_MAX - var_hdr_len) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = (uint8_t)SYS_MQTT_PKT_PUBLISH);
    }

    uint8_t header = (uint8_t)((uint8_t)SYS_MQTT_PKT_PUBLISH | ((uint8_t)qos << 1U) |
                               (retain ? MQTT_PUBLISH_RETAIN_BIT : 0U));
    size_t pos = 0U;
    ERR_TRY(write_fixed_header(buf, buf_sz, header, var_hdr_len + payload_len, &pos));

    pos += write_mqtt_string(&buf[pos], topic, topic_len);
    if (id_sz > 0U) {
        write_u16_be(&buf[pos], msg_id);
        pos += id_sz;
    }
    if (payload_len > 0U) {
        memcpy(&buf[pos], payload, payload_len);
        pos += payload_len;
    }

    *out_len = pos;
    return NULL;
}

err_h sys_mqtt_codec_build_subscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                     sys_mqtt_qos_t qos, uint16_t msg_id, size_t *out_len)
{
    if (buf == NULL || topic == NULL || out_len == NULL || msg_id == 0U ||
        (unsigned int)qos > (unsigned int)SYS_MQTT_QOS_2) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t topic_len = strlen(topic);
    if (topic_len == 0U || topic_len > UINT16_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t rem_len = 2U + 2U + topic_len + 1U;
    size_t pos = 0U;
    ERR_TRY(write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_SUBSCRIBE, rem_len, &pos));

    write_u16_be(&buf[pos], msg_id);
    pos += 2U;
    pos += write_mqtt_string(&buf[pos], topic, topic_len);
    buf[pos++] = (uint8_t)qos;

    *out_len = pos;
    return NULL;
}

err_h sys_mqtt_codec_build_unsubscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                       uint16_t msg_id, size_t *out_len)
{
    if (buf == NULL || topic == NULL || out_len == NULL || msg_id == 0U) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t topic_len = strlen(topic);
    if (topic_len == 0U || topic_len > UINT16_MAX) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t rem_len = 2U + 2U + topic_len;
    size_t pos = 0U;
    ERR_TRY(write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_UNSUBSCRIBE, rem_len, &pos));

    write_u16_be(&buf[pos], msg_id);
    pos += 2U;
    pos += write_mqtt_string(&buf[pos], topic, topic_len);

    *out_len = pos;
    return NULL;
}

err_h sys_mqtt_codec_build_pingreq(uint8_t *buf, size_t buf_sz, size_t *out_len)
{
    if (buf == NULL || out_len == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    return write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_PINGREQ, 0U, out_len);
}

err_h sys_mqtt_codec_build_disconnect(uint8_t *buf, size_t buf_sz, size_t *out_len)
{
    if (buf == NULL || out_len == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    return write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_DISCONNECT, 0U, out_len);
}

err_h sys_mqtt_codec_build_puback(uint8_t *buf, size_t buf_sz, uint16_t msg_id, size_t *out_len)
{
    if (buf == NULL || out_len == NULL || msg_id == 0U) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }
    size_t pos = 0U;
    ERR_TRY(write_fixed_header(buf, buf_sz, (uint8_t)SYS_MQTT_PKT_PUBACK, 2U, &pos));
    write_u16_be(&buf[pos], msg_id);
    *out_len = pos + 2U;
    return NULL;
}

err_h sys_mqtt_codec_get_packet_type(const uint8_t *buf, size_t len,
                                     sys_mqtt_packet_type_t *out_type)
{
    if (buf == NULL || len == 0U || out_type == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    static const uint8_t type_lut[16] = {
        0U,
        SYS_MQTT_PKT_CONNECT,
        SYS_MQTT_PKT_CONNACK,
        SYS_MQTT_PKT_PUBLISH,
        SYS_MQTT_PKT_PUBACK,
        0U,
        0U,
        0U,
        SYS_MQTT_PKT_SUBSCRIBE,
        SYS_MQTT_PKT_SUBACK,
        SYS_MQTT_PKT_UNSUBSCRIBE,
        SYS_MQTT_PKT_UNSUBACK,
        SYS_MQTT_PKT_PINGREQ,
        SYS_MQTT_PKT_PINGRESP,
        SYS_MQTT_PKT_DISCONNECT,
        0U,
    };

    uint8_t mapped = type_lut[buf[0] >> 4U];
    if (mapped == 0U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    *out_type = (sys_mqtt_packet_type_t)mapped;
    return NULL;
}

static err_h parse_fixed_header(const uint8_t *buf, size_t len, sys_mqtt_packet_type_t expected,
                                size_t *out_hdr_len, size_t *out_rem_len)
{
    if (len < 2U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = (len > 0U) ? buf[0] : 0U);
    }

    sys_mqtt_packet_type_t pkt_type = SYS_MQTT_PKT_CONNECT;
    ERR_TRY(sys_mqtt_codec_get_packet_type(buf, len, &pkt_type));
    if (pkt_type != expected) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    size_t rem_len = 0U;
    size_t consumed = 0U;
    ERR_TRY(sys_mqtt_codec_decode_remaining_length(&buf[1], len - 1U, &rem_len, &consumed));
    if (1U + consumed + rem_len != len) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    *out_hdr_len = 1U + consumed;
    *out_rem_len = rem_len;
    return NULL;
}

static err_h parse_publish_msg_id(const uint8_t *buf, size_t len, size_t *pos, uint16_t *out_id)
{
    if (len - *pos < 2U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }
    uint16_t msg_id = read_u16_be(&buf[*pos]);
    *pos += 2U;
    if (msg_id == 0U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }
    *out_id = msg_id;
    return NULL;
}

err_h sys_mqtt_codec_parse_connack(const uint8_t *buf, size_t len, uint8_t *out_return_code,
                                   bool *out_session_present)
{
    if (buf == NULL || out_return_code == NULL || out_session_present == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t hdr_len = 0U;
    size_t rem_len = 0U;
    ERR_TRY(parse_fixed_header(buf, len, SYS_MQTT_PKT_CONNACK, &hdr_len, &rem_len));

    if (rem_len != 2U || (buf[hdr_len] & 0xFEU) != 0U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    *out_session_present = (buf[hdr_len] & 0x01U) != 0U;
    *out_return_code = buf[hdr_len + 1U];
    return NULL;
}

err_h sys_mqtt_codec_parse_publish(const uint8_t *buf, size_t len, const char **out_topic,
                                   size_t *out_topic_len, const uint8_t **out_payload,
                                   size_t *out_payload_len, sys_mqtt_qos_t *out_qos,
                                   uint16_t *out_msg_id)
{
    if (any_null_4(buf, (const void *)out_topic, out_topic_len, (const void *)out_payload) ||
        any_null_4(out_payload_len, out_qos, out_msg_id, buf)) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t pos = 0U;
    size_t rem_len = 0U;
    ERR_TRY(parse_fixed_header(buf, len, SYS_MQTT_PKT_PUBLISH, &pos, &rem_len));

    uint8_t qos_raw = (uint8_t)((buf[0] >> 1U) & 0x03U);
    if (qos_raw > (uint8_t)SYS_MQTT_QOS_2 || rem_len < 2U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    size_t topic_len = (size_t)read_u16_be(&buf[pos]);
    pos += 2U;
    if (topic_len == 0U || topic_len > len - pos) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }
    const char *topic = (const char *)&buf[pos];
    pos += topic_len;

    uint16_t msg_id = 0U;
    if (qos_raw > (uint8_t)SYS_MQTT_QOS_0) {
        ERR_TRY(parse_publish_msg_id(buf, len, &pos, &msg_id));
    }

    size_t payload_len = len - pos;
    *out_topic = topic;
    *out_topic_len = topic_len;
    *out_payload = (payload_len > 0U) ? &buf[pos] : NULL;
    *out_payload_len = payload_len;
    *out_qos = (sys_mqtt_qos_t)qos_raw;
    *out_msg_id = msg_id;
    return NULL;
}

err_h sys_mqtt_codec_parse_suback(const uint8_t *buf, size_t len, uint16_t *out_msg_id,
                                  uint8_t *out_return_code)
{
    if (buf == NULL || out_msg_id == NULL || out_return_code == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t hdr_len = 0U;
    size_t rem_len = 0U;
    ERR_TRY(parse_fixed_header(buf, len, SYS_MQTT_PKT_SUBACK, &hdr_len, &rem_len));

    if (rem_len != 3U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    uint16_t msg_id = read_u16_be(&buf[hdr_len]);
    uint8_t rc = buf[hdr_len + 2U];
    if (msg_id == 0U || (rc > 0x02U && rc != 0x80U)) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    *out_msg_id = msg_id;
    *out_return_code = rc;
    return NULL;
}

err_h sys_mqtt_codec_parse_puback(const uint8_t *buf, size_t len, uint16_t *out_msg_id)
{
    if (buf == NULL || out_msg_id == NULL) {
        return ERR_NEW(ERR_MQTT_BAD_ARG);
    }

    size_t hdr_len = 0U;
    size_t rem_len = 0U;
    ERR_TRY(parse_fixed_header(buf, len, SYS_MQTT_PKT_PUBACK, &hdr_len, &rem_len));

    if (rem_len != 2U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    uint16_t msg_id = read_u16_be(&buf[hdr_len]);
    if (msg_id == 0U) {
        return ERR_NEW(ERR_MQTT_PROTOCOL, .packet_type = buf[0]);
    }

    *out_msg_id = msg_id;
    return NULL;
}
