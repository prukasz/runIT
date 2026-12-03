#pragma once

/*
 * A linker set: const entries that sources anywhere in the firmware add, gathered by the linker into one array in
 * flash. Nothing runs before app_main and nothing central lists the entries: a driver, a module router or a block type
 * adds its own with LINKER_SET_ITEM, and the one source that owns the set walks it with LINKER_SET_FOREACH.
 *
 * ESP-IDF: the owner's component has a linker fragment (LDFRAGMENTS) that maps the section `.<set>` of every archive
 * into flash_rodata with KEEP() and SURROUND(<set>), which defines `_<set>_start` and `_<set>_end`:
 *
 *   [sections:<set>]          entries: .<set>
 *   [scheme:<set>_default]    entries: <set> -> flash_rodata
 *   [mapping:<set>]           archive: *
 *                             entries: * (<set>_default); <set> -> flash_rodata KEEP() ALIGN(4) SURROUND(<set>)
 *
 * The host tests (MinGW, PE/COFF): no fragments and no start / stop symbols. The entries go into `.rdata$<set>$m`, which
 * the default script sorts between the owner's empty first (`$a`) and last (`$z`) markers.
 *
 * Either way a source that adds an entry is linked whole (WHOLE_ARCHIVE): KEEP() only stops --gc-sections, the linker
 * still leaves out an object that nothing references. An entry is a small struct (an ID and a pointer): the stride is
 * its size, and a bigger one may be padded apart by its alignment on the host.
 */

#ifdef _WIN32
#define LINKER_SET__SECTION(set, part) ".rdata$" #set "$" part
#define LINKER_SET_ITEM(set)           __attribute__((section(LINKER_SET__SECTION(set, "m")), used))
#define LINKER_SET_DEFINE(set, type)                                                                  \
  __attribute__((section(LINKER_SET__SECTION(set, "a")), used)) static const type set##__first[0]; \
  __attribute__((section(LINKER_SET__SECTION(set, "z")), used)) static const type set##__last[0]
#define LINKER_SET__BEGIN(set) (set##__first)
#define LINKER_SET__END(set)   (set##__last)
#else
#define LINKER_SET_ITEM(set)         __attribute__((section("." #set), used))
#define LINKER_SET_DEFINE(set, type) extern const type _##set##_start[], _##set##_end[]
#define LINKER_SET__BEGIN(set)       (_##set##_start)
#define LINKER_SET__END(set)         (_##set##_end)
#endif

/* The set as an array: its first entry and how many (in no given order). Only in the source that holds
 * LINKER_SET_DEFINE of the set. The end goes through an empty asm: the two ends are different objects to the compiler,
 * which may not take one from the other. */
#define LINKER_SET_BEGIN(set) (&LINKER_SET__BEGIN(set)[0])
#define LINKER_SET_COUNT(set)                                                                  \
  ({                                                                                           \
    const char* set##__end = (const char*)LINKER_SET__END(set);                                \
    __asm__("" : "+r"(set##__end));                                                            \
    (uint32_t)((set##__end - (const char*)LINKER_SET__BEGIN(set)) / sizeof(LINKER_SET__BEGIN(set)[0])); \
  })

/**
 * @brief Walks every entry of the set (in no given order); `it` is a `const type*`. Only in the source that holds
 * LINKER_SET_DEFINE of the set.
 * @usage LINKER_SET_FOREACH(sys_device_types, sys_device_type_entry_t, it) { if (it->id == id) return it->type; }
 */
#define LINKER_SET_FOREACH(set, type, it) \
  for (const type *it = LINKER_SET_BEGIN(set), *it##__end = it + LINKER_SET_COUNT(set); it < it##__end; it++)
