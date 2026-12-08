# vm_blocks — decisions

- IF's condition is always a formula (EXPR's bytecode), a plain one `in0`, not a condition pin or a separate "if formula" block — one block and one path in the body; an EXPR wired to an IF was the same thing in two blocks.
- INCREMENT is one block with a direction, not INCREMENT and DECREMENT — the same body; the app shows the direction.
- INCREMENT changes the variable in place in its own type, holding at the ends of the type — the same conversion as SET's constant; a counter that wraps is COUNTER with `wrap`.
- COUNTER reads its count from its CV output every pass, not from its state — a retained CV survives a restart and a write from the app is counted on from, with no second copy to keep in step.
- COUNTER samples UP and DOWN on every pass, enabled or not — enabling the block is never an edge.
- COUNTER is one block for CTU, CTD and CTUD — the pins wired choose; an unwired pin reads false.
- COUNTER's LOAD and QD are `hidden` in its descriptor — the canvas shows the basic counter, the VM keeps the full CTUD (a smaller block in the VM refused: a load and "at min" would need more blocks).
- ITERATE's ITEM is a pointer cell the block links to the element's object each turn, not a copy of the element — the body reads and writes the element itself; an array of numbers, whose elements are not objects, leaves ITEM: the app reads ITEM there as ARRAY[@INDEX], still the element itself (a copy into ITEM would leave the array unwritten).
- ITERATE resolves ARRAY again every turn — a block of the body may replace or free a heap array; a pointer kept across turns could dangle.
- ITERATE reports its budget with FOR's `ERR_VM_FOR_BAD_LOOP` — the same condition, no new tag.
