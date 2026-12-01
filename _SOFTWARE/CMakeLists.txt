# The firmware is runit-esp/ (runit-esp/runit.cmake); this lets the ESP-IDF extension build it from the _SOFTWARE
# folder of runit.code-workspace.
cmake_minimum_required(VERSION 3.16)
include("${CMAKE_CURRENT_LIST_DIR}/runit-esp/runit.cmake")
project(runIT)
