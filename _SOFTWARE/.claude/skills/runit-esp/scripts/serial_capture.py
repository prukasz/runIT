"""Non-interactive serial capture: reset the ESP32 via RTS/DTR and print output for N seconds.
Usage: python serial_capture.py <PORT> [seconds] [baud] [--no-reset]
"""
import sys, time
import serial

from router_link import LineSplitter

sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # a pipe on Windows is cp1252

port = sys.argv[1]
secs = float(sys.argv[2]) if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else 15.0
baud = int(sys.argv[3]) if len(sys.argv) > 3 and not sys.argv[3].startswith("--") else 921600  # the console's rate (CONFIG_ESP_CONSOLE_UART_BAUDRATE)
reset = "--no-reset" not in sys.argv

s = serial.Serial()
s.port, s.baudrate, s.timeout = port, baud, 0.2
s.dtr = False
s.rts = False
s.open()
if reset:
    # EN low (RTS=1, DTR=0) then release -> normal boot (IO0 not held)
    s.dtr = False; s.rts = True; time.sleep(0.2)
    s.rts = False; time.sleep(0.05)

lines = LineSplitter()  # the console is binary: text as it is, each frame as one line
end = time.time() + secs
total = 0
while time.time() < end:
    data = s.read(4096)
    if data:
        total += len(data)
        sys.stdout.write(lines.feed(data))
        sys.stdout.flush()
s.close()
print(f"\n--- captured {total} bytes in {secs:.0f}s on {port} @ {baud} ---")
