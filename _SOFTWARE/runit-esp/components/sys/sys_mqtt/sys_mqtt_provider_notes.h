typedef struct {
    
    RingbufHandle_t tx_rb;          // Bufor kołowy dla nieblokującego TX (FreeRTOS Ringbuffer)
    char pub_topic[64];             // Temat do publikacji wychodzącej
    char sub_topic[64];             // Temat do subskrypcji przychodzącej
} sys_mqtt_provider_driver_t;

//w sys_data+provider ustawić driver na strukture wyżej, do tego dopisać otrzymane id oraz ustawić swoją funkcję tx
//pula jest statycznie alokowana
sys_data_provider_t providers[10];   // Instancje providera rejestrowana w systemie
sys_mqtt_provider_driver_t drivers[10];

sys_data_provider_create(pub_topic, sub_topic, id, buf_len) // na samym końcu po utworzeniu providera wykonać sys_data_provider_add(*provider)
//pusty topic znaczy że nie wysyłamy lub nie odbieramy

sys_mqtt_tx_f(sys_data_provider_t* self, const uint8_t* data, uint32_t len, uint8_t flags) // dane dostaje z data_provider - z góry , zaimplementować obsługe flag urgent i nowait
//wziąć pod uwagę, że można wywołać dwie funkcje na raz zrobić tak, żeby się dało i sie nie popsuło

//obsługa mqtt callback - wyszukanie odpowiedniego providera i wywołanie jego rx function (jesli jest), jeśli nie ma znaczy że provider nie istnieje i dane wywalam do śmietnika

//maksymalna długość pakietu to 512

destroy(sys_data_provider_t *p); // najpierw wywołać sys_data_provider_remove, a potem usunac u w tym module

change_topic_pub(provider_id, topic) //każda z tych funkcji przyjmuje cmd_f_params
change_topic_sub(provider_id, topic)
get_topic_pub(provider_id)
get_topic_sub(provider_id)