"""Smart Automatic Pet Feeder - desktop interface for BLE modules (HM-10 / AT-09 / CC41 / JDY-08 ...).

Install:  pip install bleak
Do NOT pair the module in Windows settings (remove it if it is listed).
The app scans for it and connects directly.
"""
import asyncio
import queue
import threading
import time
from datetime import datetime, timedelta
from tkinter import messagebox, ttk
import tkinter as tk

from bleak import BleakClient, BleakScanner

CHUNK = 20  # default BLE payload size


class FeederApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Smart Automatic Pet Feeder (BLE)")
        self.geometry("540x600")
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()
        self.q = queue.Queue()
        self.client = None
        self.char = None
        self.no_resp = False
        self.rx_buf = ""
        self.found = {}  # label -> address
        self.schedules = []
        self.address = None
        self.want_connected = False   # True while the user wants the link up
        self.busy = False             # a connect attempt is in progress
        self.last_tx = time.monotonic()
        self._build()
        self.after(100, self.poll)
        self.run(self._keepalive())

    # ---------- UI ----------
    def _build(self):
        pad = {"padx": 8, "pady": 4}

        conn = ttk.LabelFrame(self, text="Connection (Bluetooth LE)")
        conn.pack(fill="x", **pad)
        self.dev_var = tk.StringVar()
        self.dev_box = ttk.Combobox(conn, textvariable=self.dev_var, width=34, state="readonly")
        self.dev_box.grid(row=0, column=0, **pad)
        self.scan_btn = ttk.Button(conn, text="Scan", command=self.scan)
        self.scan_btn.grid(row=0, column=1, **pad)
        self.conn_btn = ttk.Button(conn, text="Connect", command=self.toggle_connection)
        self.conn_btn.grid(row=0, column=2, **pad)
        self.status = tk.StringVar(value="Disconnected")
        ttk.Label(conn, textvariable=self.status).grid(row=1, column=0, columnspan=3, sticky="w", **pad)

        add = ttk.LabelFrame(self, text="Add feeding schedule")
        add.pack(fill="x", **pad)
        now = datetime.now()
        self.date_var = tk.StringVar(value=now.strftime("%Y-%m-%d"))
        self.time_var = tk.StringVar(value=(now + timedelta(minutes=2)).strftime("%H:%M"))
        self.dur_var = tk.StringVar(value="2.0")
        ttk.Label(add, text="Date (YYYY-MM-DD)").grid(row=0, column=0, **pad)
        ttk.Entry(add, textvariable=self.date_var, width=14).grid(row=0, column=1, **pad)
        ttk.Label(add, text="Time (HH:MM, 24h)").grid(row=1, column=0, **pad)
        ttk.Entry(add, textvariable=self.time_var, width=14).grid(row=1, column=1, **pad)
        ttk.Label(add, text="Dispense seconds").grid(row=2, column=0, **pad)
        ttk.Entry(add, textvariable=self.dur_var, width=14).grid(row=2, column=1, **pad)
        ttk.Button(add, text="Add to list", command=self.add_schedule).grid(row=0, column=2, rowspan=3, **pad)

        lst = ttk.LabelFrame(self, text="Schedules")
        lst.pack(fill="both", expand=True, **pad)
        self.listbox = tk.Listbox(lst, height=7)
        self.listbox.pack(fill="both", expand=True, **pad)
        row = ttk.Frame(lst)
        row.pack(fill="x")
        ttk.Button(row, text="Remove selected", command=self.remove_selected).pack(side="left", **pad)
        ttk.Button(row, text="Clear list", command=self.clear_list).pack(side="left", **pad)

        act = ttk.LabelFrame(self, text="Actions")
        act.pack(fill="x", **pad)
        ttk.Button(act, text="Send schedules to feeder", command=self.send_schedules).pack(side="left", **pad)
        ttk.Button(act, text="Feed now", command=self.feed_now).pack(side="left", **pad)

        self.log = tk.Text(self, height=7, state="disabled")
        self.log.pack(fill="x", **pad)

    # ---------- thread-safe messaging ----------
    def post(self, kind, payload=None):
        self.q.put((kind, payload))

    def poll(self):
        try:
            while True:
                kind, payload = self.q.get_nowait()
                if kind == "log":
                    self.write_log(payload)
                elif kind == "status":
                    self.status.set(payload)
                elif kind == "devices":
                    self.found = payload
                    self.dev_box["values"] = list(payload.keys())
                    if payload and not self.dev_var.get():
                        self.dev_var.set(list(payload.keys())[0])
                    self.scan_btn.config(state="normal")
                elif kind == "connected":
                    self.conn_btn.config(text="Disconnect" if payload else "Connect", state="normal")
                elif kind == "error":
                    messagebox.showerror("Error", payload)
                    self.scan_btn.config(state="normal")
                    self.conn_btn.config(state="normal")
        except queue.Empty:
            pass
        self.after(100, self.poll)

    def write_log(self, msg):
        self.log.config(state="normal")
        self.log.insert("end", f"{datetime.now():%H:%M:%S}  {msg}\n")
        self.log.see("end")
        self.log.config(state="disabled")

    def run(self, coro):
        asyncio.run_coroutine_threadsafe(coro, self.loop)

    # ---------- scanning ----------
    def scan(self):
        self.scan_btn.config(state="disabled")
        self.status.set("Scanning for 6 seconds...")
        self.run(self._scan())

    async def _scan(self):
        try:
            devices = await BleakScanner.discover(timeout=6.0)
            named = [d for d in devices if d.name]
            others = [d for d in devices if not d.name]
            found = {}
            for d in named + others:
                found[f"{d.name or '(no name)'}  [{d.address}]"] = d.address
            self.post("devices", found)
            self.post("status", f"Found {len(found)} device(s)")
        except Exception as e:
            self.post("error", f"Scan failed: {e}\nCheck that the laptop's Bluetooth is on.")

    # ---------- connection ----------
    def toggle_connection(self):
        if self.client and self.client.is_connected:
            self.conn_btn.config(state="disabled")
            self.run(self._disconnect())
            return
        label = self.dev_var.get()
        if not label:
            messagebox.showinfo("Select device", "Click Scan and choose your module first.")
            return
        self.conn_btn.config(state="disabled")
        self.post("status", "Connecting...")
        self.address = self.found[label]
        self.want_connected = True
        self.run(self._connect(self.address))

    async def _connect(self, address, silent=False):
        self.busy = True
        try:
            client = None
            char = None
            for attempt in range(1, 4):
                self.post("status", f"Connecting... (try {attempt}/3)")
                try:
                    client = BleakClient(address, disconnected_callback=self._on_disconnect,
                                         winrt={"use_cached_services": False})
                except TypeError:  # older bleak without the winrt option
                    client = BleakClient(address, disconnected_callback=self._on_disconnect)
                try:
                    await asyncio.wait_for(client.connect(), timeout=15)
                except Exception:
                    try:
                        await client.disconnect()
                    except Exception:
                        pass
                    await asyncio.sleep(1.5)
                    continue
                for svc in client.services:
                    for ch in svc.characteristics:
                        props = ch.properties
                        if "write" in props or "write-without-response" in props:
                            if char is None or "ffe1" in ch.uuid.lower():
                                char = ch
                if char is not None:
                    break
                await client.disconnect()
                await asyncio.sleep(1.5)
            if char is None:
                raise RuntimeError("Could not read the module's services after 3 tries.\n"
                                   "Power-cycle the module, remove it from Windows Bluetooth devices, "
                                   "then Scan and Connect again.")
            self.no_resp = "write-without-response" in char.properties
            if "notify" in char.properties:
                await client.start_notify(char, self._on_rx)
            self.client, self.char = client, char
            await self._send_raw(self._time_line())
            self.post("connected", True)
            self.post("status", f"Connected ({char.uuid[:8]})")
            return True
        except Exception as e:
            self.post("connected", False)
            self.post("status", "Disconnected")
            if not silent:
                self.want_connected = False
                self.post("error", f"Connection failed: {e}")
            return False
        finally:
            self.busy = False

    async def _disconnect(self):
        self.want_connected = False   # user asked: do not auto-reconnect
        try:
            await self.client.disconnect()
        finally:
            self.client = None
            self.post("connected", False)
            self.post("status", "Disconnected")

    def _on_disconnect(self, dropped):
        if dropped is not self.client:
            return                    # an old or failed client, ignore
        self.client = None
        self.post("connected", False)
        self.post("log", "! Link dropped")
        if self.want_connected and not self.busy:
            self.post("status", "Link dropped - reconnecting...")
            asyncio.run_coroutine_threadsafe(self._auto_reconnect(), self.loop)
        else:
            self.post("status", "Disconnected")

    async def _auto_reconnect(self):
        for attempt in range(1, 11):
            if not self.want_connected:
                return
            self.post("status", f"Reconnecting... (attempt {attempt}/10)")
            await asyncio.sleep(3)
            if await self._connect(self.address, silent=True):
                self.post("log", "! Reconnected")
                return
        self.want_connected = False
        self.post("status", "Auto-reconnect gave up - click Connect")

    async def _keepalive(self):
        """Ping the feeder every ~8 s of silence so the link stays active."""
        while True:
            await asyncio.sleep(2)
            c = self.client
            if c and c.is_connected and not self.busy and time.monotonic() - self.last_tx > 8:
                try:
                    await self._send_raw("L", quiet=True)
                except Exception:
                    pass

    def _on_rx(self, _char, data):
        self.rx_buf += data.decode(errors="ignore")
        while "\n" in self.rx_buf:
            line, self.rx_buf = self.rx_buf.split("\n", 1)
            if line.strip() and not line.startswith("OK LIST"):
                self.post("log", f"< {line.strip()}")

    # ---------- sending ----------
    @staticmethod
    def _time_line():
        n = datetime.now()
        return f"T,{n.year},{n.month},{n.day},{n.hour},{n.minute},{n.second}"

    async def _send_raw(self, line, quiet=False):
        data = (line + "\n").encode()
        if not quiet:
            self.post("log", f"> {line}")
        self.last_tx = time.monotonic()
        if line.startswith("F,"):   # feeder is busy while dispensing
            try:
                self.last_tx += int(line.split(",")[1]) / 1000 + 1
            except ValueError:
                pass
        for i in range(0, len(data), CHUNK):
            await self.client.write_gatt_char(self.char, data[i:i + CHUNK], response=not self.no_resp)
            await asyncio.sleep(0.06)

    async def _send_many(self, lines, gap=0.4):
        try:
            for line in lines:
                await self._send_raw(line)
                await asyncio.sleep(gap)
        except Exception as e:
            self.post("error", f"Send failed: {e}")

    def send_lines(self, lines):
        if not (self.client and self.client.is_connected):
            messagebox.showwarning("Not connected", "Connect to the feeder first.")
            return False
        self.run(self._send_many(lines))
        return True

    # ---------- schedules ----------
    def add_schedule(self):
        try:
            when = datetime.strptime(f"{self.date_var.get()} {self.time_var.get()}", "%Y-%m-%d %H:%M")
            dur = float(self.dur_var.get())
            if not 0.1 <= dur <= 20:
                raise ValueError("Dispense time must be 0.1 - 20 seconds")
            if len(self.schedules) >= 10:
                raise ValueError("Maximum of 10 schedules")
        except ValueError as e:
            messagebox.showerror("Invalid input", str(e))
            return
        self.schedules.append((when, dur))
        self.schedules.sort()
        self.refresh_list()

    def refresh_list(self):
        self.listbox.delete(0, "end")
        for when, dur in self.schedules:
            self.listbox.insert("end", f"{when:%Y-%m-%d  %H:%M}   -   {dur:.1f} s")

    def remove_selected(self):
        for i in reversed(self.listbox.curselection()):
            del self.schedules[i]
        self.refresh_list()

    def clear_list(self):
        self.schedules.clear()
        self.refresh_list()

    def send_schedules(self):
        lines = [self._time_line(), "C"]
        for when, dur in self.schedules:
            lines.append(f"A,{when.year},{when.month},{when.day},{when.hour},{when.minute},{int(dur * 1000)}")
        if self.send_lines(lines):
            self.write_log(f"Sending {len(self.schedules)} schedule(s)")

    def feed_now(self):
        try:
            dur = float(self.dur_var.get())
            if not 0.1 <= dur <= 20:
                raise ValueError
        except ValueError:
            messagebox.showerror("Invalid input", "Dispense seconds must be 0.1 - 20")
            return
        self.send_lines([f"F,{int(dur * 1000)}"])


if __name__ == "__main__":
    FeederApp().mainloop()
