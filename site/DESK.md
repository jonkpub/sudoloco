# Mateo’s apartment

Open [the interactive desk](https://sudoloco-noir-review.newbpwn.workers.dev/#desk) or choose **Try live demo** on the product page. The film cuts to Mateo’s laptop at 40.23 seconds. The setup recording plays on his phone while the laptop displays a one-use demo QR. A successful scan pauses the movie and opens the interactive workspace. Select **Use the desk** to take over without a second device. **Back** returns to the movie at the same time.

The walkthrough pairs a virtual iPhone, follows a failing sample through Activity, Changes, Quick Shell and Live Peek, then applies the local repair and checks the result. During the film Linux starts in the background. The walkthrough waits for guest events and resumes the chase after the demonstration. Use **Take control**, touch a device or type to interrupt the guide. Pairing a physical phone and sending it the Linux display both require viewer interaction.

## What to try

1. Take control while the virtual iPhone is paired, or select **Use virtual iPhone** at the opening prompt. In Activity, inspect the failed build. Use Changes and Quick Shell to run the demo check, apply the fix, and restore the failure. Try muting Slack, archiving a notification and switching filters.
2. Open Live Peek after Linux finishes booting. The virtual iPhone mirrors the local guest display. Switch to the laptop, move a window or open another terminal, then look back at the phone. Laptop and iPhone controls enlarge a device. Select the same control again on a wide screen to return to the full scene.
3. Select **Pair my phone** to create a fresh invitation. Scan it with the phone camera. The browser companion can exercise the sample workflows and respond to a guest demo request. A second device cannot reuse the invitation. The room lasts ten minutes at most and closes on disconnect.
4. In the terminal try `demo diff`, `demo fix`, `demo break`, `demo check` or `sudoloco request`. The last one asks for a demo decision. Add an optional message to **Approve** or **Decline**, or use **Reply** to send instructions without approval. The guest prints the note as text and exits with code 0, 1 or 2 respectively. Use sample messages only. Closing the desk discards the virtual machine.

## Implementation boundaries

- The scene uses Three.js. Each device has its own moving surface. Projected DOM controls preserve focus, scrolling, keyboard input and QR readability. Narrow screens focus one device at a time.
- The laptop boots the unmodified Tiny Core 11 ISO under local v86 with a small in-memory startup overlay. X11, FLWM, the terminal, filesystem and shell are real. This disposable x86 Linux system has 256 MiB of guest RAM, a roughly 20 MB ISO, and no configured network adapter. Boot speed depends on the browser. See [sources and redistribution notes](public/linux/sources.txt).
- The phone is an interactive demo of the PWA. The setup movie uses a recording from a test PWA. A small awk check in the guest inspects the real sample file. Its pass or fail signal updates the companion’s Activity and Changes panels. The phone summarizes the known exercise. Arbitrary edits are visible inside the VM. Additional notifications, shell examples and audit history use demo data.
- Virtual Live Peek copies only the local guest framebuffer to a second canvas. It does not capture the viewer’s desktop. A separate phone receives fixed demo signals. Only an outstanding request can carry a phone decision message of up to 280 characters through the relay. If the laptop user explicitly chooses Share Linux while the phone is in Live Peek, the relay also forwards the guest framebuffer, including any visible text, at 400 × 300 grayscale and up to one frame per second for one minute. Stop sharing and Keep private are available on the laptop. Messages enter the guest as escaped UTF-8 bytes and are printed using a fixed format. No production passkey registration or host enrollment happens in this demo.
- The terminal-only demo at /#linux remains available. The earlier short and the Rune chapter reader retain their original audio and captions.

## Verify and rebuild

From site/ build and start the preview as in README.md. In another terminal run:

```sh
node desk.test.mjs http://127.0.0.1:4418/ webkit
node desk.test.mjs http://127.0.0.1:4418/ chromium
node film-pair.test.mjs http://127.0.0.1:4418/
```

The film test decodes the projected screen from a headless screenshot and joins from another browser context. Keep one-use URLs and screenshots of active pairing codes out of logs. To refresh the interactive soundtrack after film/voice.py, use the same VOICE_MODELS environment and run `python3 film/desk-voice.py`. The remixed street dialogue uses public/night.vtt.
