# Smart Automatic Pet Feeder: Android app

A phone app for the Arduino pet feeder in `firmware/pet_feeder.ino`. It does what the desktop program `firmware/feeder_gui_ble.py` does, with a lilac and white look:

- Find the Bluetooth LE module, connect, and keep the link alive (automatic reconnect).
- Send the phone's date and time to the feeder on every connect.
- Calendar of feedings, add and remove feedings, send them to the feeder.
- **Feed now** with an adjustable portion (gate open time in seconds).
- Activity log with a Details switch that shows the raw lines sent and received.

## Get the APK (no Android Studio needed)

1. Push this folder to GitHub (branch `main` or `master`).
2. Open the repository, tab **Actions**, run **Build Android APK** (it also starts by itself on every push).
3. When it is green, open the run and download the artifact **PetFeeder-debug-apk**. Unzip it and copy `app-debug.apk` to the phone.
4. Install it (allow "install unknown apps" if the phone asks).
5. On first launch allow **Nearby devices** (Android 12 and newer) or **Location** (Android 11 and older, only needed to scan for Bluetooth).

You can also open `app/src/main/assets/index.html` in desktop Chrome. It then runs in demo mode with a simulated feeder, which is handy for looking at the screens.

## Hardware

The firmware talks to the module at 9600 baud with SoftwareSerial.

| Part | Arduino |
|---|---|
| Module TX | D10 (Arduino RX) |
| Module RX | D11 (Arduino TX) through a 1k + 2k voltage divider |
| Servo signal | D9 |
| Servo power | external 5 to 6 V supply, not the Arduino 5V pin |
| Grounds | all common |

The module must be **Bluetooth LE**: HM-10, AT-09, CC41, JDY-08 and similar (they all use the FFE1 characteristic, which the app prefers). HC-05 and HC-06 are classic Bluetooth and cannot be found by this app. The comment at the top of `pet_feeder.ino` says HC-05, but the desktop program and this app both expect a BLE module.

Pair the module in the phone's Bluetooth settings first. The Device tab then lists only the paired devices. If a module cannot be paired, use "Module not in the list? Search nearby" to scan and connect directly.

## How the connection works (and why it should not fail like before)

- Lists the paired devices. The nearby scan (6 seconds, BLE scanner) is a fallback behind a link.
- Asks for the right permissions first (`BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT` on Android 12+, Location on Android 11 and older). If Bluetooth or Location is off, the app shows a screen that says so, with a button.
- Connects with up to 3 tries of 15 seconds each. A failed try closes the old Bluetooth handle completely before the next one, which avoids the classic "connects only on the second try" problem.
- Writes the preferred characteristic (FFE1 first), write without response when the module supports it, in 20 byte pieces with a 60 ms gap.
- Replies from the feeder are assembled into lines at the newline, like the desktop program.
- If the link drops, the app reconnects by itself (10 tries, 3 seconds apart) and sends the time again. Press **Disconnect** to stop that.
- After 8 seconds of silence the app sends `L` as a ping.
- If the module is linked but the Arduino never answers, the app says so (check the D10 and D11 wires, the baud rate, the power).
- The last used device is reconnected automatically when the app starts.

## Using it

1. **Device** tab: pick the module, press **Connect**. The time is synced automatically.
2. **Home** tab: set the portion and press **Feed now**.
3. **Schedule** tab: pick a day, **Add feeding** (date, time, gate open time), then **Send to feeder**. Sending does: time, clear, add each feeding, then check the count.

Notes:

- The feeder has no real time clock. After a power cut it forgets the time and the schedules. The app sends the time every time it connects, but you have to press **Send to feeder** again for the schedules. The app tells you when the feeder list is not the same as the app list.
- The feeder holds 10 feedings. Feedings that are already in the past are not sent.
- A feeding that is more than 60 seconds late (for example the feeder was off) is skipped by the firmware.
- Portion: 0.1 to 20 seconds of gate open time. Weigh the food once to calibrate.

## Protocol (from the firmware)

```
T,YYYY,MM,DD,HH,MM,SS      set time           -> OK TIME
A,YYYY,MM,DD,HH,MM,DUR_MS  add feeding        -> OK ADD n   (or ERR FULL)
C                          clear all feedings -> OK CLEAR
F,DUR_MS                   feed now           -> OK FEED, then DONE
L                          list               -> OK LIST n
(boot)                                         -> READY
(after a scheduled feeding)                    -> FED n
```

## Project layout

```
app/src/main/assets/        the whole app screen (index.html, style.css, app.js, logic.js, fonts)
app/src/main/java/...       MainActivity.kt: Bluetooth LE bridge in a WebView
firmware/                   the Arduino sketch and the desktop program
.github/workflows/          builds the APK on GitHub
```

Build locally with `./gradlew assembleDebug` (JDK 17 and the Android SDK needed). The APK is `app/build/outputs/apk/debug/app-debug.apk`.
