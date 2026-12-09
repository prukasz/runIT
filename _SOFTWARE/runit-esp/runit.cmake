if(NOT DEFINED ENV{IDF_PATH})
    set(ENV{IDF_PATH} "C:/esp/v6.1/esp-idf")
endif()

# The firmware's project setup, included by runit-esp/CMakeLists.txt and by _SOFTWARE/CMakeLists.txt (the ESP-IDF
# extension building the _SOFTWARE folder of runit.code-workspace, into _SOFTWARE/build). Paths are taken from this
# file's folder, so both builds use runit-esp/sdkconfig.esp32s3 (in git; idf.ps1 gives the ESP32's, sdkconfig.esp32) and the
# same components.
set(RUNIT_ESP "${CMAKE_CURRENT_LIST_DIR}")
if(NOT SDKCONFIG)
    set(SDKCONFIG "${RUNIT_ESP}/sdkconfig.esp32s3")
endif()
if(NOT SDKCONFIG_DEFAULTS)
    set(SDKCONFIG_DEFAULTS "${RUNIT_ESP}/sdkconfig.defaults")
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

# The firmware: a project of its own (its sdkconfig and build/). components/ holds the components, grouped by layer
# (core -> sys -> devices/{soc,chips,virtual} -> vm). A component is built when its folder is found here.
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/core")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys/bus")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys/wireless")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/soc")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/chips")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/virtual")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/providers")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/vm")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/app")

# ESP-IDF finds main/ only beside the top-level CMakeLists.txt.
if(NOT CMAKE_SOURCE_DIR STREQUAL RUNIT_ESP)
    list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/main")
endif()

# The runIT components' options: Kconfig.runit, not ESP-IDF's sdkconfig (tools/runit_config.py). <build>/runit_config/
# holds kconfig/<component>.h, one per component, rewritten only when its values change, so a changed option rebuilds
# the files that include its component's header and no others. Made at configure (the first compile and
# compile_commands.json have them) and by the build whenever runit.config, a Kconfig.runit or the tool changes. Runs
# after project(), when the components' targets exist.
function(runit_config_setup)
    idf_build_get_property(python PYTHON)
    set(out "${CMAKE_BINARY_DIR}/runit_config")
    set(tool "${RUNIT_ESP}/tools/runit_config.py")
    execute_process(COMMAND ${python} ${tool} gen ${out} RESULT_VARIABLE failed)
    if(failed)
        message(FATAL_ERROR "tools/runit_config.py gen failed: Kconfig.runit or runit.config")
    endif()
    file(GLOB_RECURSE kconfigs CONFIGURE_DEPENDS "${RUNIT_ESP}/components/*/Kconfig.runit")
    set(headers "")
    foreach(k ${kconfigs})
        get_filename_component(dir ${k} DIRECTORY)
        get_filename_component(comp ${dir} NAME)
        list(APPEND headers "${out}/kconfig/${comp}.h")
    endforeach()
    add_custom_command(OUTPUT "${out}/runit_config.stamp" BYPRODUCTS ${headers}
                       COMMAND ${python} ${tool} gen ${out}
                       DEPENDS ${tool} "${RUNIT_ESP}/Kconfig.runit" "${RUNIT_ESP}/runit.config" ${kconfigs}
                       COMMENT "runIT options (runit.config)" VERBATIM)
    add_custom_target(runit_config DEPENDS "${out}/runit_config.stamp")

    # Every runIT component: the headers on its include path, made before it compiles.
    idf_build_get_property(comps BUILD_COMPONENTS)
    foreach(c ${comps})
        idf_component_get_property(dir ${c} COMPONENT_DIR)
        idf_component_get_property(lib ${c} COMPONENT_LIB)
        if(NOT (dir MATCHES "^${RUNIT_ESP}/(components|main)(/|$)") OR NOT TARGET ${lib})
            continue()
        endif()
        add_dependencies(${lib} runit_config)
        get_target_property(type ${lib} TYPE)
        if(type STREQUAL "INTERFACE_LIBRARY")
            target_include_directories(${lib} INTERFACE ${out})
        else()
            target_include_directories(${lib} PRIVATE ${out})
        endif()
    endforeach()

    # LVGL reads sys_render's lvgl_impl/lv_conf.h, which takes its pool's size from kconfig/sys_render.h.
    if("lvgl__lvgl" IN_LIST comps)
        idf_component_get_property(lvgl_lib lvgl__lvgl COMPONENT_LIB)
        add_dependencies(${lvgl_lib} runit_config)
        target_include_directories(${lvgl_lib} PRIVATE ${out})
    endif()
endfunction()
cmake_language(DEFER DIRECTORY ${CMAKE_SOURCE_DIR} CALL runit_config_setup)
