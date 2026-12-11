/*
  Smart Automatic Pet Feeder - Arduino Uno + HC-05 + MG945 servo

  Wiring:
    Servo signal  -> D9
    HC-05 TXD     -> D10 (Arduino RX)
    HC-05 RXD     -> D11 (Arduino TX) THROUGH a voltage divider (1k + 2k)
    Servo power   -> external 5-6V supply (NOT the Arduino 5V pin)
    All grounds   -> common (Arduino GND, supply GND, HC-05 GND, servo GND)

  Serial protocol (115 chars max per line, '\n' terminated, 9600 baud):
    T,YYYY,MM,DD,HH,MM,SS      set current date/time
    A,YYYY,MM,DD,HH,MM,DUR_MS  add a feeding schedule (DUR_MS = gate open time)
    C                          clear all schedules
    F,DUR_MS                   feed now (manual dispense)
    L                          list schedules
*/

#include <SoftwareSerial.h>
#include <Servo.h>

const uint8_t PIN_SERVO = 9;
const uint8_t PIN_BT_RX = 10;
const uint8_t PIN_BT_TX = 11;

// --- Calibrate these for your mechanism ---
const int ANGLE_CLOSED = 0;
const int ANGLE_OPEN   = 90;
// ------------------------------------------

const uint8_t MAX_SCHEDULES = 10;
const unsigned int MAX_DUR_MS = 20000;

struct Schedule {
  long when;          // seconds since 2000-01-01 00:00:00
  unsigned int durMs;
  bool done;
  bool used;
};

SoftwareSerial bt(PIN_BT_RX, PIN_BT_TX);
Servo gate;
Schedule schedules[MAX_SCHEDULES];

bool timeSet = false;
long baseSec = 0;
unsigned long baseMillis = 0;

char buf[64];
uint8_t len = 0;

long daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  long era = (y >= 0 ? y : y - 399) / 400;
  long yoe = y - era * 400;
  long doy = (153L * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return era * 146097L + doe - 719468L;
}

long toSec(int y, int mo, int d, int h, int mi, int s) {
  long days = daysFromCivil(y, mo, d) - daysFromCivil(2000, 1, 1);
  return days * 86400L + h * 3600L + mi * 60L + s;
}

long nowSec() {
  return baseSec + (long)((millis() - baseMillis) / 1000UL);
}

void dispense(unsigned int ms) {
  if (ms > MAX_DUR_MS) ms = MAX_DUR_MS;
  gate.attach(PIN_SERVO);
  gate.write(ANGLE_OPEN);
  delay(ms);
  gate.write(ANGLE_CLOSED);
  delay(600);
  gate.detach();   // stops jitter while idle
}

void handleCommand(char *line) {
  char cmd = line[0];
  int y, mo, d, h, mi, s;
  long dur;

  if (cmd == 'T') {
    if (sscanf(line, "T,%d,%d,%d,%d,%d,%d", &y, &mo, &d, &h, &mi, &s) == 6) {
      baseSec = toSec(y, mo, d, h, mi, s);
      baseMillis = millis();
      timeSet = true;
      bt.println(F("OK TIME"));
    } else bt.println(F("ERR TIME"));
  }
  else if (cmd == 'A') {
    if (sscanf(line, "A,%d,%d,%d,%d,%d,%ld", &y, &mo, &d, &h, &mi, &dur) == 6) {
      for (uint8_t i = 0; i < MAX_SCHEDULES; i++) {
        if (!schedules[i].used) {
          schedules[i].when = toSec(y, mo, d, h, mi, 0);
          schedules[i].durMs = (unsigned int)constrain(dur, 100, MAX_DUR_MS);
          schedules[i].done = false;
          schedules[i].used = true;
          bt.print(F("OK ADD "));
          bt.println(i);
          return;
        }
      }
      bt.println(F("ERR FULL"));
    } else bt.println(F("ERR ADD"));
  }
  else if (cmd == 'C') {
    for (uint8_t i = 0; i < MAX_SCHEDULES; i++) schedules[i].used = false;
    bt.println(F("OK CLEAR"));
  }
  else if (cmd == 'F') {
    if (sscanf(line, "F,%ld", &dur) == 1) {
      bt.println(F("OK FEED"));
      dispense((unsigned int)constrain(dur, 100, MAX_DUR_MS));
      bt.println(F("DONE"));
    } else bt.println(F("ERR FEED"));
  }
  else if (cmd == 'L') {
    uint8_t n = 0;
    for (uint8_t i = 0; i < MAX_SCHEDULES; i++) if (schedules[i].used) n++;
    bt.print(F("OK LIST "));
    bt.println(n);
  }
}

void setup() {
  bt.begin(9600);          // HC-05 default data baud
  for (uint8_t i = 0; i < MAX_SCHEDULES; i++) schedules[i].used = false;
  gate.attach(PIN_SERVO);
  gate.write(ANGLE_CLOSED);
  delay(600);
  gate.detach();
  bt.println(F("READY"));
}

void loop() {
  while (bt.available()) {
    char c = bt.read();
    if (c == '\n' || c == '\r') {
      if (len > 0) {
        buf[len] = '\0';
        handleCommand(buf);
        len = 0;
      }
    } else if (len < sizeof(buf) - 1) {
      buf[len++] = c;
    }
  }

  if (timeSet) {
    long now = nowSec();
    for (uint8_t i = 0; i < MAX_SCHEDULES; i++) {
      if (schedules[i].used && !schedules[i].done && now >= schedules[i].when) {
        schedules[i].done = true;
        if (now - schedules[i].when < 60) {   // skip stale (missed) schedules
          dispense(schedules[i].durMs);
          bt.print(F("FED "));
          bt.println(i);
        }
      }
    }
  }
}
