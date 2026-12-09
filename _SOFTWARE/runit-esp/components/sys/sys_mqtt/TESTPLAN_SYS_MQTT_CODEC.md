# Plan testów modułu: sys_mqtt_codec

## Weryfikacja wskaźników wyjściowych w dekoderze

Funkcja `sys_mqtt_codec_parse_publish` nie kopiuje danych do osobnych buforów, lecz ustawia wskaźniki `out_topic` i `out_payload` bezpośrednio na odpowiednie offsety wewnątrz bufora wejściowego `buf`. W testach weryfikuje się:
1. Kod zwracany (`err_h`): `err == NULL` dla poprawnej ramki lub odpowiedni kod błędu (`ERR_MQTT_BAD_ARG`, `ERR_MQTT_PROTOCOL`) dla błędnego wejścia.
2. Adres w buforze wejściowym: `out_topic == (const char *)&pkt[offset_t]` oraz `out_payload == &pkt[offset_p]`.
3. Długość i zawartość: porównanie `out_topic_len` i `out_payload_len` oraz bajtów pamięci przez `memcmp(...) == 0` (bez `strcmp`, ponieważ napisy w ramce MQTT nie mają znaku `'\0'`).
4. Ochrona granic (`len`): dla uciętych ramek funkcja musi zwrócić `ERR_MQTT_PROTOCOL` bez odczytu poza `pkt + len`.

## Przypadki testowe

| ID | Opis | Dane wejściowe | Oczekiwany wynik i struktura ramki | Źródło w DESIGN |
| --- | --- | --- | --- | --- |
| TC-01 | `sys_mqtt_codec_encode_remaining_length`: 1 bajt min | `length = 0`, `buf_sz = 4` | `err == NULL`, `*out_written = 1`, `{0x00}` | §3 |
| TC-02 | `sys_mqtt_codec_encode_remaining_length`: 1 bajt max | `length = 127`, `buf_sz = 4` | `err == NULL`, `*out_written = 1`, `{0x7F}` | §3 |
| TC-03 | `sys_mqtt_codec_encode_remaining_length`: 2 bajty min | `length = 128`, `buf_sz = 4` | `err == NULL`, `*out_written = 2`, `{0x80, 0x01}` | §3 |
| TC-04 | `sys_mqtt_codec_encode_remaining_length`: 2 bajty max | `length = 16383`, `buf_sz = 4` | `err == NULL`, `*out_written = 2`, `{0xFF, 0x7F}` | §3 |
| TC-05 | `sys_mqtt_codec_encode_remaining_length`: 3 bajty min | `length = 16384`, `buf_sz = 4` | `err == NULL`, `*out_written = 3`, `{0x80, 0x80, 0x01}` | §3 |
| TC-06 | `sys_mqtt_codec_encode_remaining_length`: 3 bajty max | `length = 2097151`, `buf_sz = 4` | `err == NULL`, `*out_written = 3`, `{0xFF, 0xFF, 0x7F}` | §3 |
| TC-07 | `sys_mqtt_codec_encode_remaining_length`: 4 bajty min | `length = 2097152`, `buf_sz = 4` | `err == NULL`, `*out_written = 4`, `{0x80, 0x80, 0x80, 0x01}` | §3 |
| TC-08 | `sys_mqtt_codec_encode_remaining_length`: 4 bajty max | `length = 268435455`, `buf_sz = 4` | `err == NULL`, `*out_written = 4`, `{0xFF, 0xFF, 0xFF, 0x7F}` | §3 |
| TC-09 | `sys_mqtt_codec_encode_remaining_length`: dokładne dopasowanie `buf_sz` | `length = 128`, `buf_sz = 2`, tablica 4 B z wartownikami w `buf[2..3]` | `err == NULL`, `*out_written = 2`, `{0x80, 0x01}`, bajty `buf[2..3]` bez zmian | §3 |
| TC-10 | `sys_mqtt_codec_encode_remaining_length`: `buf_sz = 0` | `buf != NULL`, `buf_sz = 0`, `length = 0` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 1`, `buffer_len = 0`), brak zapisu do `buf` | §3 |
| TC-11 | `sys_mqtt_codec_encode_remaining_length`: za mały bufor (1 B dla 2 B) | `length = 128`, `buf_sz = 1` | `ERR_MQTT_BUFFER_FULL` | §3 |
| TC-12 | `sys_mqtt_codec_encode_remaining_length`: za mały bufor (2 B dla 3 B) i wartowniki | `length = 16384`, `buf_sz = 2`, tablica 4 B z wartownikami w `buf[2..3]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 3`, `buffer_len = 2`), bajty `buf[2..3]` bez zmian | §3 |
| TC-13 | `sys_mqtt_codec_encode_remaining_length`: przekroczenie max | `length = 268435456`, `buf_sz = 4` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-14 | `sys_mqtt_codec_encode_remaining_length`: priorytet `ERR_MQTT_PROTOCOL` nad `buf_sz` | `length = 268435456`, `buf_sz = 1` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-15 | `sys_mqtt_codec_encode_remaining_length`: `buf == NULL` | `buf = NULL`, `buf_sz = 4`, `length = 10` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-16 | `sys_mqtt_codec_encode_remaining_length`: `out_written == NULL` | `buf != NULL`, `buf_sz = 4`, `length = 10`, `out_written = NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-17 | `sys_mqtt_codec_decode_remaining_length`: 1 bajt min | `{0x00}`, `len = 1` | `err == NULL`, `*out_len = 0`, `*consumed = 1` | §3 |
| TC-18 | `sys_mqtt_codec_decode_remaining_length`: 1 bajt max | `{0x7F}`, `len = 1` | `err == NULL`, `*out_len = 127`, `*consumed = 1` | §3 |
| TC-19 | `sys_mqtt_codec_decode_remaining_length`: 2 bajty min | `{0x80, 0x01}`, `len = 2` | `err == NULL`, `*out_len = 128`, `*consumed = 2` | §3 |
| TC-20 | `sys_mqtt_codec_decode_remaining_length`: 4 bajty max | `{0xFF, 0xFF, 0xFF, 0x7F}`, `len = 4` | `err == NULL`, `*out_len = 268435455`, `*consumed = 4` | §3 |
| TC-21 | `sys_mqtt_codec_decode_remaining_length`: ramka urwana | `{0x80}`, `len = 1` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-22 | `sys_mqtt_codec_decode_remaining_length`: ponad 4 bajty | `{0x80, 0x80, 0x80, 0x80, 0x01}`, `len = 5` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-23 | `sys_mqtt_codec_decode_remaining_length`: wskaźnik NULL | `buf = NULL`, `len = 1` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-24 | `sys_mqtt_codec_build_connect`: poprawna ramka bez logowania | `client_id="node1"`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=true`, `buf_sz=64` | `err == NULL`, `*out_len = 19`, `{0x10, 0x11, 0x00, 0x04, 'M', 'Q', 'T', 'T', 0x04, 0x02, 0x00, 0x3C, 0x00, 0x05, 'n', 'o', 'd', 'e', '1'}` | §3 |
| TC-25 | `sys_mqtt_codec_build_connect`: pusty `client_id` i `clean=false` | `client_id=""`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=false`, `buf_sz=64` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-26 | `sys_mqtt_codec_build_connect`: `client_id == NULL` | `client_id=NULL`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=true`, `buf_sz=64` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-27 | `sys_mqtt_codec_build_connect`: za mały bufor (granica o 1 B) | `client_id="node1"`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=true`, `buf_sz=18`, wartowniki za `buf[17]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 19`, `buffer_len = 18`), bajty za `buf_sz` bez zmian | §3 |
| - | `sys_mqtt_codec_build_connect`: nazwa użytkownika i hasło | `client_id="node1"`, `username="bob"`, `password="pw"`, `keepalive=60`, `clean=true`, `buf_sz=64` | `err == NULL`, `*out_len = 28`, flagi połączenia `0xC2`, po `client_id` nazwa `{0x00, 0x03, 'b', 'o', 'b'}` i hasło `{0x00, 0x02, 'p', 'w'}` | §3 |
| - | `sys_mqtt_codec_build_connect`: sama nazwa użytkownika (puste hasło) | `client_id="n"`, `username="bob"`, `password=""`, `keepalive=30`, `clean=true` | `err == NULL`, flagi połączenia `0x82`, brak pola hasła | §3 |
| - | `sys_mqtt_codec_build_connect`: hasło bez nazwy użytkownika | `client_id="n"`, `username=""`, `password="secret"`, `keepalive=30`, `clean=true` | ramka jak bez logowania (hasło nie jest wysyłane) | §3 |
| - | `sys_mqtt_codec_build_connect`: za mały bufor z logowaniem (granica o 1 B) | `client_id="node1"`, `username="bob"`, `password="pw"`, `buf_sz=27` | `ERR_MQTT_BUFFER_FULL`, bajt `buf[27]` bez zmian; przy `buf_sz=28` sukces | §3 |
| TC-28 | `sys_mqtt_codec_build_publish`: QoS 0 (bez `msg_id`) | `topic="t/1"`, `payload="hi"`, `len=2`, `qos=0`, `retain=false`, `msg_id=99`, `buf_sz=32` | `err == NULL`, `*out_len = 9`, `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}` | §3 |
| TC-29 | `sys_mqtt_codec_build_publish`: QoS 1 + RETAIN (z `msg_id`) | `topic="t/1"`, `payload="hi"`, `len=2`, `qos=1`, `retain=true`, `msg_id=0x1234`, `buf_sz=32` | `err == NULL`, `*out_len = 11`, `{0x33, 0x09, 0x00, 0x03, 't', '/', '1', 0x12, 0x34, 'h', 'i'}` | §3 |
| TC-30 | `sys_mqtt_codec_build_publish`: pusty temat | `topic=""`, `payload="hi"`, `len=2`, `qos=0`, `retain=false`, `msg_id=0`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-31 | `sys_mqtt_codec_build_publish`: `payload == NULL` przy `len > 0` | `topic="t/1"`, `payload=NULL`, `len=3`, `qos=0`, `retain=false`, `msg_id=0`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-32 | `sys_mqtt_codec_build_publish`: nieprawidłowy QoS | `topic="t/1"`, `payload="hi"`, `len=2`, `qos=3`, `retain=false`, `msg_id=1`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-33 | `sys_mqtt_codec_build_publish`: za mały bufor i wartowniki | `topic="t/1"`, `payload="hi"`, `len=2`, `qos=0`, `retain=false`, `msg_id=0`, `buf_sz=4`, wartowniki za `buf[3]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 9`, `buffer_len = 4`), bajty za `buf_sz` bez zmian | §3 |
| TC-34 | `sys_mqtt_codec_build_subscribe`: poprawny pakiet | `topic="cmd/#"`, `qos=1`, `msg_id=0x0007`, `buf_sz=32` | `err == NULL`, `*out_len = 12`, `{0x82, 0x0A, 0x00, 0x07, 0x00, 0x05, 'c', 'm', 'd', '/', '#', 0x01}` | §3 |
| TC-35 | `sys_mqtt_codec_build_subscribe`: `topic == NULL` | `topic=NULL`, `qos=1`, `msg_id=0x0007`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-36 | `sys_mqtt_codec_build_subscribe`: pusty temat | `topic=""`, `qos=1`, `msg_id=0x0007`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-37 | `sys_mqtt_codec_build_subscribe`: nieprawidłowy QoS | `topic="cmd/#"`, `qos=3`, `msg_id=0x0007`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-38 | `sys_mqtt_codec_build_subscribe`: za mały bufor (granica o 1 B) | `topic="cmd/#"`, `qos=1`, `msg_id=0x0007`, `buf_sz=11`, wartowniki za `buf[10]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 12`, `buffer_len = 11`), bajty za `buf_sz` bez zmian | §3 |
| TC-39 | `sys_mqtt_codec_build_unsubscribe`: poprawny pakiet | `topic="cmd/#"`, `msg_id=0x0008`, `buf_sz=32` | `err == NULL`, `*out_len = 11`, `{0xA2, 0x09, 0x00, 0x08, 0x00, 0x05, 'c', 'm', 'd', '/', '#'}` | §3 |
| TC-40 | `sys_mqtt_codec_build_unsubscribe`: pusty temat | `topic=""`, `msg_id=0x0008`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-41 | `sys_mqtt_codec_build_unsubscribe`: za mały bufor (granica o 1 B) | `topic="cmd/#"`, `msg_id=0x0008`, `buf_sz=10`, wartowniki za `buf[9]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 11`, `buffer_len = 10`), bajty za `buf_sz` bez zmian | §3 |
| TC-42 | `sys_mqtt_codec_build_pingreq`: poprawna ramka | `buf_sz=2` | `err == NULL`, `*out_len = 2`, `{0xC0, 0x00}` | §3 |
| TC-43 | `sys_mqtt_codec_build_pingreq`: za mały bufor (granica o 1 B) | `buf_sz=1`, wartowniki za `buf[0]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 2`, `buffer_len = 1`), bajty za `buf_sz` bez zmian | §3 |
| TC-44 | `sys_mqtt_codec_build_pingreq`: wskaźnik NULL | `buf=NULL`, `buf_sz=2` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-45 | `sys_mqtt_codec_build_disconnect`: poprawna ramka | `buf_sz=2` | `err == NULL`, `*out_len = 2`, `{0xE0, 0x00}` | §3 |
| TC-46 | `sys_mqtt_codec_build_disconnect`: za mały bufor (granica o 1 B) | `buf_sz=1`, wartowniki za `buf[0]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 2`, `buffer_len = 1`), bajty za `buf_sz` bez zmian | §3 |
| TC-47 | `sys_mqtt_codec_build_disconnect`: wskaźnik NULL | `buf=NULL`, `buf_sz=2` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-48 | `sys_mqtt_codec_build_puback`: poprawny pakiet | `msg_id=0x1234`, `buf_sz=4` | `err == NULL`, `*out_len = 4`, `{0x40, 0x02, 0x12, 0x34}` | §3 |
| TC-49 | `sys_mqtt_codec_build_puback`: zerowe `msg_id` | `msg_id=0`, `buf_sz=4` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-50 | `sys_mqtt_codec_build_puback`: za mały bufor (granica o 1 B) | `msg_id=0x1234`, `buf_sz=3`, wartowniki za `buf[2]` | `ERR_MQTT_BUFFER_FULL` (`needed_len = 4`, `buffer_len = 3`), bajty za `buf_sz` bez zmian | §3 |
| TC-51 | `sys_mqtt_codec_build_puback`: wskaźnik NULL | `buf=NULL`, `buf_sz=4`, `msg_id=0x1234` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-52 | `sys_mqtt_codec_get_packet_type`: PUBLISH z flagami | `{0x32}`, `len=1` | `err == NULL`, `*out_type = SYS_MQTT_PKT_PUBLISH` | §3 |
| TC-53 | `sys_mqtt_codec_get_packet_type`: PINGRESP | `{0xD0}`, `len=1` | `err == NULL`, `*out_type = SYS_MQTT_PKT_PINGRESP` | §3 |
| TC-54 | `sys_mqtt_codec_get_packet_type`: zabroniony kod 0x00 | `{0x00}`, `len=1` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-55 | `sys_mqtt_codec_get_packet_type`: zabroniony kod 0xF0 | `{0xF0}`, `len=1` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-56 | `sys_mqtt_codec_get_packet_type`: pusty bufor | `len=0` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-57 | `sys_mqtt_codec_parse_connack`: akceptacja z sesją | `{0x20, 0x02, 0x01, 0x00}`, `len=4` | `err == NULL`, `*out_session_present = true`, `*out_return_code = 0x00` | §3 |
| TC-58 | `sys_mqtt_codec_parse_connack`: odmowa autoryzacji | `{0x20, 0x02, 0x00, 0x05}`, `len=4` | `err == NULL`, `*out_session_present = false`, `*out_return_code = 0x05` | §3 |
| TC-59 | `sys_mqtt_codec_parse_connack`: ucięty pakiet | `{0x20, 0x02, 0x00}`, `len=3` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-60 | `sys_mqtt_codec_parse_connack`: zły typ pakietu | `{0xD0, 0x02, 0x00, 0x00}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-61 | `sys_mqtt_codec_parse_publish`: poprawny QoS 0 | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9` | `err == NULL`, `*out_topic == &pkt[4]`, `*out_topic_len = 3`, `*out_payload == &pkt[7]`, `*out_payload_len = 2`, `*out_qos = 0`, `*out_msg_id = 0` | §3 |
| TC-62 | `sys_mqtt_codec_parse_publish`: poprawny QoS 1 + RETAIN | `{0x33, 0x09, 0x00, 0x03, 't', '/', '1', 0x12, 0x34, 'h', 'i'}`, `len=11` | `err == NULL`, `*out_topic == &pkt[4]`, `*out_topic_len = 3`, `*out_payload == &pkt[9]`, `*out_payload_len = 2`, `*out_qos = 1`, `*out_msg_id = 0x1234` | §3 |
| TC-63 | `sys_mqtt_codec_parse_publish`: `topic_len > len` | `{0x30, 0x05, 0x00, 0x0A, 't', '/', '1'}`, `len=7` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-64 | `sys_mqtt_codec_parse_publish`: brak miejsca na `msg_id` (QoS 1) | `{0x32, 0x06, 0x00, 0x03, 't', '/', '1', 0x12}`, `len=8` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-65 | `sys_mqtt_codec_parse_publish`: nieprawidłowe QoS = 3 | `{0x36, 0x07, 0x00, 0x03, 't', '/', '1', 0x00, 0x01}`, `len=9` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-66 | `sys_mqtt_codec_parse_publish`: wskaźnik NULL | `buf=NULL`, `len=9` | `ERR_MQTT_BAD_ARG` | §3 |
| TC-67 | `sys_mqtt_codec_parse_suback`: przyznany QoS 1 | `{0x90, 0x03, 0x00, 0x07, 0x01}`, `len=5` | `err == NULL`, `*out_msg_id = 0x0007`, `*out_return_code = 0x01` | §3 |
| TC-68 | `sys_mqtt_codec_parse_suback`: odrzucenie 0x80 | `{0x90, 0x03, 0x00, 0x07, 0x80}`, `len=5` | `err == NULL`, `*out_msg_id = 0x0007`, `*out_return_code = 0x80` | §3 |
| TC-69 | `sys_mqtt_codec_parse_suback`: ucięty pakiet | `{0x90, 0x03, 0x00, 0x07}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-70 | `sys_mqtt_codec_parse_puback`: poprawny pakiet | `{0x40, 0x02, 0x12, 0x34}`, `len=4` | `err == NULL`, `*out_msg_id = 0x1234` | §3 |
| TC-71 | `sys_mqtt_codec_parse_puback`: ucięty pakiet | `{0x40, 0x02, 0x12}`, `len=3` | `ERR_MQTT_PROTOCOL` | §3 |
| TC-72 | `sys_mqtt_codec_parse_puback`: zły typ pakietu | `{0x20, 0x02, 0x12, 0x34}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_build_connect`: pusty `client_id` przy `clean=true` | `client_id=""`, `keepalive=0`, `clean=true`, `buf_sz=32` | `err == NULL`, `*out_len = 14`, `{0x10, 0x0C, 0x00, 0x04, 'M', 'Q', 'T', 'T', 0x04, 0x02, 0x00, 0x00, 0x00, 0x00}` | §3 |
| - | `sys_mqtt_codec_build_connect`: `clean=false` i 2-bajtowy `keepalive` | `client_id="node1"`, `keepalive=300`, `clean=false`, `buf_sz=32` | `err == NULL`, `*out_len = 19`, `{0x10, 0x11, 0x00, 0x04, 'M', 'Q', 'T', 'T', 0x04, 0x00, 0x01, 0x2C, 0x00, 0x05, 'n', 'o', 'd', 'e', '1'}` | §3 |
| - | `sys_mqtt_codec_build_connect`: `buf == NULL` | `buf=NULL`, `buf_sz=64`, `client_id="node1"`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=true` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_connect`: `out_len == NULL` | `buf!=NULL`, `buf_sz=64`, `client_id="node1"`, `username=NULL`, `password=NULL`, `keepalive=60`, `clean=true`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_publish`: pusty ładunek (`payload=NULL, len=0`) | `topic="t/1"`, `payload=NULL`, `len=0`, `qos=0`, `retain=false`, `msg_id=0`, `buf_sz=16` | `err == NULL`, `*out_len = 7`, `{0x30, 0x05, 0x00, 0x03, 't', '/', '1'}` | §3 |
| - | `sys_mqtt_codec_build_publish`: wielobajtowy `remaining_length` | `topic="t/1"`, `payload` 130 B, `len=130`, `qos=0`, `retain=false`, `msg_id=0`, `buf_sz=160` | `err == NULL`, `*out_len = 138`, nagłówek `{0x30, 0x87, 0x01, 0x00, 0x03, 't', '/', '1'}` + 130 B ładunku | §3 |
| - | `sys_mqtt_codec_build_publish`: `msg_id == 0` przy `qos > 0` | `topic="t/1"`, `payload="hi"`, `len=2`, `qos=1`, `retain=false`, `msg_id=0`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_publish`: `buf == NULL` | `buf=NULL`, `buf_sz=32`, `topic="t/1"`, `payload="hi"`, `len=2`, `qos=0` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_publish`: `topic == NULL` | `buf!=NULL`, `buf_sz=32`, `topic=NULL`, `payload="hi"`, `len=2`, `qos=0` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_publish`: `out_len == NULL` | `buf!=NULL`, `buf_sz=32`, `topic="t/1"`, `payload="hi"`, `len=2`, `qos=0`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_subscribe`: `msg_id == 0` | `topic="cmd/#"`, `qos=1`, `msg_id=0`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_unsubscribe`: `msg_id == 0` | `topic="cmd/#"`, `msg_id=0`, `buf_sz=32` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_subscribe`: `buf == NULL` | `buf=NULL`, `buf_sz=32`, `topic="cmd/#"`, `qos=1`, `msg_id=0x0007` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_subscribe`: `out_len == NULL` | `buf!=NULL`, `buf_sz=32`, `topic="cmd/#"`, `qos=1`, `msg_id=0x0007`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_unsubscribe`: `buf == NULL` | `buf=NULL`, `buf_sz=32`, `topic="cmd/#"`, `msg_id=0x0008` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_unsubscribe`: `topic == NULL` | `buf!=NULL`, `buf_sz=32`, `topic=NULL`, `msg_id=0x0008` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_unsubscribe`: `out_len == NULL` | `buf!=NULL`, `buf_sz=32`, `topic="cmd/#"`, `msg_id=0x0008`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_subscribe`: `SYS_MQTT_QOS_2`, `msg_id=0x1234` i dokładne `buf_sz` | `topic="a/b"`, `qos=SYS_MQTT_QOS_2`, `msg_id=0x1234`, `buf_sz=10`, wartowniki za `buf[9]` | `err == NULL`, `*out_len = 10`, `{0x82, 0x08, 0x12, 0x34, 0x00, 0x03, 'a', '/', 'b', 0x02}`, bajty za `buf_sz` bez zmian | §3 |
| - | `sys_mqtt_codec_build_subscribe`: wielobajtowe `remaining_length` | `topic` 125 B, `qos=0`, `msg_id=0x0001`, `buf_sz=140` | `err == NULL`, `*out_len = 133`, nagłówek `{0x82, 0x82, 0x01, 0x00, 0x01, 0x00, 0x7D}` + 125 B tematu + `{0x00}` | §3 |
| - | `sys_mqtt_codec_build_pingreq`: `out_len == NULL` | `buf!=NULL`, `buf_sz=2`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_disconnect`: `out_len == NULL` | `buf!=NULL`, `buf_sz=2`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_puback`: `out_len == NULL` | `buf!=NULL`, `buf_sz=4`, `msg_id=0x1234`, `out_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_build_puback`: maksymalne `msg_id = 0xFFFF` | `msg_id=0xFFFF`, `buf_sz=4` | `err == NULL`, `*out_len = 4`, `{0x40, 0x02, 0xFF, 0xFF}` | §3 |
| - | `sys_mqtt_codec_get_packet_type`: `buf == NULL` | `buf=NULL`, `len=1` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_get_packet_type`: `out_type == NULL` | `{0xD0}`, `len=1`, `out_type=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_get_packet_type`: SUBSCRIBE (`0x82`) | `{0x82}`, `len=1` | `err == NULL`, `*out_type = SYS_MQTT_PKT_SUBSCRIBE` | §3 |
| - | `sys_mqtt_codec_get_packet_type`: UNSUBSCRIBE (`0xA2`) | `{0xA2}`, `len=1` | `err == NULL`, `*out_type = SYS_MQTT_PKT_UNSUBSCRIBE` | §3 |
| - | `sys_mqtt_codec_get_packet_type`: nieobsługiwany typ spoza enuma (`0x50`) | `{0x50}`, `len=1` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_connack`: `buf == NULL` | `buf=NULL`, `len=4` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_connack`: `out_return_code == NULL` | `{0x20, 0x02, 0x00, 0x00}`, `len=4`, `out_return_code=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_connack`: `out_session_present == NULL` | `{0x20, 0x02, 0x00, 0x00}`, `len=4`, `out_session_present=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_connack`: błędne `remaining_length != 2` | `{0x20, 0x03, 0x00, 0x00}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_connack`: nadmiarowa długość `len != 4` | `{0x20, 0x02, 0x00, 0x00, 0xFF}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_topic == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_topic=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_topic_len == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_topic_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_payload == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_payload=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_payload_len == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_payload_len=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_qos == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_qos=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `out_msg_id == NULL` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h', 'i'}`, `len=9`, `out_msg_id=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_publish`: zły typ pakietu | `{0x40, 0x02, 0x12, 0x34}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_publish`: niezgodność `len` z `remaining_length` | `{0x30, 0x07, 0x00, 0x03, 't', '/', '1', 'h'}`, `len=8` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_publish`: pusty ładunek (`payload_len == 0`) | `{0x30, 0x05, 0x00, 0x03, 't', '/', '1'}`, `len=7` | `err == NULL`, `*out_topic == &pkt[4]`, `*out_topic_len = 3`, `*out_payload = NULL`, `*out_payload_len = 0`, `*out_qos = 0`, `*out_msg_id = 0` | §3 |
| - | `sys_mqtt_codec_parse_publish`: pusty temat (`topic_len == 0`) | `{0x30, 0x04, 0x00, 0x00, 'h', 'i'}`, `len=6` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_publish`: wielobajtowe `remaining_length` | `{0x30, 0x87, 0x01, 0x00, 0x03, 't', '/', '1', ...130 B...}`, `len=138` | `err == NULL`, `*out_topic == &pkt[5]`, `*out_topic_len = 3`, `*out_payload == &pkt[8]`, `*out_payload_len = 130`, `*out_qos = 0`, `*out_msg_id = 0` | §3 |
| - | `sys_mqtt_codec_parse_publish`: `msg_id == 0` przy `QoS > 0` | `{0x32, 0x07, 0x00, 0x03, 't', '/', '1', 0x00, 0x00}`, `len=9` | `ERR_MQTT_PROTOCOL` | §3 |


| - | `sys_mqtt_codec_parse_suback`: `buf == NULL` | `buf=NULL`, `len=5` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_suback`: `out_msg_id == NULL` | `{0x90, 0x03, 0x00, 0x07, 0x01}`, `len=5`, `out_msg_id=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_suback`: `out_return_code == NULL` | `{0x90, 0x03, 0x00, 0x07, 0x01}`, `len=5`, `out_return_code=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_puback`: `buf == NULL` | `buf=NULL`, `len=4` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_puback`: `out_msg_id == NULL` | `{0x40, 0x02, 0x12, 0x34}`, `len=4`, `out_msg_id=NULL` | `ERR_MQTT_BAD_ARG` | §3 |
| - | `sys_mqtt_codec_parse_suback`: zły typ pakietu | `{0x40, 0x03, 0x00, 0x07, 0x01}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_suback`: błędne `remaining_length != 3` | `{0x90, 0x04, 0x00, 0x07, 0x01}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_suback`: nadmiarowa długość `len != 5` | `{0x90, 0x03, 0x00, 0x07, 0x01, 0xFF}`, `len=6` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_suback`: `msg_id == 0` | `{0x90, 0x03, 0x00, 0x00, 0x01}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_puback`: błędne `remaining_length != 2` | `{0x40, 0x03, 0x12, 0x34}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_puback`: nadmiarowa długość `len != 4` | `{0x40, 0x02, 0x12, 0x34, 0xFF}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_puback`: `msg_id == 0` | `{0x40, 0x02, 0x00, 0x00}`, `len=4` | `ERR_MQTT_PROTOCOL` | §3 |
| - | `sys_mqtt_codec_parse_suback`: niedozwolony kod zwrotny (`0x03`) | `{0x90, 0x03, 0x00, 0x07, 0x03}`, `len=5` | `ERR_MQTT_PROTOCOL` | §3 |
