# Fako Watch

Multi-source seismic and volcanic monitoring for Mount Cameroon (Fako), built for the Reactor Hackathon.

Fako Watch combines three data sources (seismic stations, seismoscopes and eyewitness reports), correlates them into events with an Activity Level (1–5) and a Confidence score, and tells residents what is happening in simple English and Pidgin, by app and SMS. It rates current activity only and never predicts eruptions.

## Repository

| Path | Contents |
|---|---|
| [`Fako_Watch_PRD.md`](Fako_Watch_PRD.md) | Product requirements (v1.1): requirement IDs, acceptance criteria, data contract and traceability matrix |
| [`mobile/`](mobile/) | Resident mobile app: React Native, Expo SDK 58, TypeScript, Expo Router |

The backend, simulator and analyst dashboard are the next phases (see the PRD, §12).

## Run the mobile app

```bash
cd mobile
npm install
npm start
```

Scan the QR code with Expo Go on a phone connected to the same Wi-Fi. Sign in with any valid Cameroon number and the development code `123456`. More details are in [`mobile/README.md`](mobile/README.md).

## Photo credits

Photographs come from Wikimedia Commons. Licences and sources are listed in [`mobile/assets/images/CREDITS.md`](mobile/assets/images/CREDITS.md).
