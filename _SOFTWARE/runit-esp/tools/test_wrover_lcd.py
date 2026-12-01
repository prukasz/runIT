#!/usr/bin/env python3
"""Bring up the ESP-WROVER-KIT v4.1 SPI LCD (ILI9341/ST7789V) and show the built-in LVGL test screen.

Usage:
    python runit-esp/tools/test_wrover_lcd.py COM18
    python runit-esp/tools/test_wrover_lcd.py COM18 --panel st7789 --invert
    python runit-esp/tools/test_wrover_lcd.py COM18 --rotation 1 --brightness 3000
    python runit-esp/tools/test_wrover_lcd.py COM18 --teardown
"""
import argparse
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runit_defs as defs  # noqa: E402
import session_client as sc  # noqa: E402

SPI_DEV_ID = 10
LCD_DEV_ID = 11

# ESP-WROVER-KIT v4.1 onboard LCD wiring
PIN_SCLK = 19
PIN_MOSI = 23
PIN_MISO = 25
PIN_CS = 22
PIN_DC = 21
PIN_RST = 18
PIN_BL = 5

RENDER_OP_INSTALL = 0x01
RENDER_OP_RESET = 0x02
RENDER_OP_ROTATION = 0x03
RENDER_OP_START = 0x04
RENDER_OP_STOP = 0x05
RENDER_OP_TEST_SCREEN = 0x06


def main() -> int:
    ap = argparse.ArgumentParser(description="Test ESP-WROVER-KIT v4.1 SPI LCD + LVGL")
    ap.add_argument("port", help="Serial port (e.g. COM18)")
    ap.add_argument("--baud", type=int, default=921600)
    ap.add_argument("--panel", choices=["ili9341", "st7789"], default="ili9341")
    ap.add_argument("--freq", type=int, default=20_000_000, help="SPI clock Hz")
    ap.add_argument("--rotation", type=int, choices=[0, 1, 2, 3], default=0)
    ap.add_argument("--brightness", type=int, default=4095)
    ap.add_argument("--no-bgr", action="store_true", help="Disable BGR colour order flag")
    ap.add_argument("--invert", action="store_true", help="Enable colour inversion flag")
    ap.add_argument("--teardown", action="store_true", help="Reset render and remove LCD + SPI devices")
    args = ap.parse_args()

    key_dev = defs.sym("MODULE_ID_SYS_DEVICE")
    key_render = defs.sym("MODULE_ID_RENDER")
    r_dir = defs.sym("CMD_DIR_READ")
    w_dir = defs.sym("CMD_DIR_WRITE")

    dev_create = defs.contract_op("DEVICE", "CREATE")
    dev_remove = defs.contract_op("DEVICE", "REMOVE")
    disp_geom = defs.contract_op("DISPLAY", "GEOMETRY")
    disp_health = defs.contract_op("DISPLAY", "HEALTH")

    link = sc.Link(args.port, args.baud)
    try:
        if not link.hello():
            print("FAIL: HELLO timed out")
            return 1
        dst = link.board

        def dev_cmd(d: int, dev_id: int, op: int, payload: bytes = b"") -> bytes:
            st, resp = link.call(dst, bytes([key_dev, d, dev_id]) + struct.pack("<H", op) + payload)
            if st != 0:
                raise RuntimeError(f"DEV ERR id={dev_id} op={op:#06x} st={st} resp={resp.hex()}")
            return resp

        def svc_cmd(key: int, d: int, op: int, payload: bytes = b"") -> bytes:
            st, resp = link.call(dst, bytes([key, d, op]) + payload)
            if st != 0:
                raise RuntimeError(f"SVC ERR key={key:#x} op={op:#x} st={st} resp={resp.hex()}")
            return resp

        # Clean previous state if present
        link.call(dst, bytes([key_render, w_dir, RENDER_OP_RESET]))
        link.call(dst, bytes([key_dev, w_dir, LCD_DEV_ID]) + struct.pack("<H", dev_remove))
        link.call(dst, bytes([key_dev, w_dir, SPI_DEV_ID]) + struct.pack("<H", dev_remove))

        if args.teardown:
            print("Teardown complete.")
            return 0

        # 1. Create ESP_SPI on SPI2 (HSPI)
        spi_cfg = struct.pack("<BBBBBBBI", 2, 0, PIN_SCLK, 0, PIN_MOSI, 0, PIN_MISO, 16384)
        dev_cmd(w_dir, SPI_DEV_ID, dev_create, struct.pack("<HB", 0x004F, 0) + spi_cfg)

        # 2. Create DEVICE_SPI_LCD
        flags = (1 << 4) | (1 << 5)  # BL_ACTIVE_LOW | READABLE
        if not args.no_bgr:
            flags |= 1 << 0  # BGR
        if args.invert:
            flags |= 1 << 1  # INVERT
        panel_id = 0 if args.panel == "ili9341" else 1
        lcd_cfg = struct.pack(
            "<BBIBBBBBBBBHHHHHBBB",
            SPI_DEV_ID, 0, args.freq,
            0, PIN_CS,
            0, PIN_DC,
            0, PIN_RST,
            0, PIN_BL,
            args.brightness,
            240, 320, 0, 0,
            panel_id,
            args.rotation,
            flags,
        )
        dev_cmd(w_dir, LCD_DEV_ID, dev_create, struct.pack("<HB", 0x0050, 0) + lcd_cfg)

        # 3. Verify GEOMETRY & HEALTH
        w, h, fmt, flush_max = struct.unpack("<HHBI", dev_cmd(r_dir, LCD_DEV_ID, disp_geom))
        health, pmode = struct.unpack("<BB", dev_cmd(r_dir, LCD_DEV_ID, disp_health))
        health_names = {0: "UNKNOWN", 1: "OK", 2: "RESTARTED", 3: "NO_ANSWER"}
        print(f"LCD GEOMETRY: {w}x{h} fmt={fmt} flush_max={flush_max}")
        print(f"LCD HEALTH:   {health_names.get(health, health)} (RDDPM={pmode:#04x})")

        # 4. Install sys_render, draw test screen, and start rendering
        install_args = struct.pack("<BBIB", LCD_DEV_ID, 0xFF, 32768, 30)
        svc_cmd(key_render, w_dir, RENDER_OP_INSTALL, install_args)
        svc_cmd(key_render, w_dir, RENDER_OP_TEST_SCREEN)
        svc_cmd(key_render, w_dir, RENDER_OP_START)
        link.listen(1.2)
        print("OK: LVGL test screen is running on ESP-WROVER-KIT LCD!")
        return 0
    finally:
        link.s.close()


if __name__ == "__main__":
    raise SystemExit(main())
