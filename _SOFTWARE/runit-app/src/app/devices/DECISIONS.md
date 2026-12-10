# Devices — decisions

- A Write stores in `writePlan`'s order: the boot list and the project tag are removed first and stored last, the tag after the boot list — a Write cut off on any link or by a power cut leaves a board that boots its profile only and names no project, never one that boots two projects mixed (refused: a commit record in the firmware).
- Every record's image is checked against `SYS_ACTIONS_MAX_BYTES` (from the bundled limits) before anything is sent, the profile's before its JSON is erased — a refusal halfway would leave the board with part of a Write.
- The Wi-Fi and MQTT records are not part of a Write's plan — a board whose project was cut off stays reachable over Wi-Fi.
