# board_id decisions

- The id lives in the store, not in Kconfig — the app sets it per board of a project; the Kconfig value is only the default.
- The name is stored with the id, in one `board_id_save` and one stored value (`[u8 id][name]`) — the two are one identity the sessions announce together (one event, one apply); two writers could leave them apart, and two stored values could be left apart by a cut-off save (refused: a key each).
- Bluetooth and MQTT take the name from `board_name`, they keep none — one place to change, nothing to disagree (a name of Bluetooth's own and one of MQTT's were refused).
- A saved id and name are taken by `board_id_apply`, a tick after the answer — the answer leaves under the old id and the peers are told of the new one.
- The board does not check that names differ in a project — it knows one board; the app knows the project and refuses a name twice.
- A name is 1 to 15 printable ASCII characters — it is the Bluetooth advertising name too, which holds 15.
