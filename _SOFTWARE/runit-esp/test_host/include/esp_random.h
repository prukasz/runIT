#pragma once
#include <stdint.h>
/* The hardware random generator: on the host the word the test set last (0 until set). */
uint32_t esp_random(void);
void host_random_set(uint32_t value);
