# runIT TODO

## VM / Firmware ↔ Descriptors

- [ ] **VM block `scale` / `rscale` crosscheck**: Verify in `templates/crosscheck.py` (or `runit-app/tests/engine/catalog/catalog.test.ts`) that every `scale` on `args` and `returns` in `runit-esp/components/vm/vm_blocks/**/block_*.json` matches the corresponding `.scale` / `.rscale` array entry in `vm_block_*.c` (`k_ops`). Currently `op` codes and `state_len` are cross-checked against C, while VM block `scale`/`rscale` values are not.
