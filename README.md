# The Door

A WebXR mixed-reality experience for Quest 3. A handle pokes out of your real floor; pull it up and a door rises out of the ground. Open it to see another world through the doorway, walk through, and close it behind you.

Three.js, no assets — all geometry, textures, and sound are generated in code.

## Run it on the Quest

```bash
npm install
npm run dev
```

On the Quest (same Wi-Fi), open the Network URL Vite prints, e.g. `https://192.168.1.153:5173`. The certificate is self-signed: choose **Advanced → Proceed**. Tap **Enter**.

## Controls

Trigger, grip, or a hand-tracking pinch all grab.

- Grab the brass ring on the floor and lift past waist height
- Grab either doorknob and push/pull to swing the door
- Walk through the open doorway to enter; walk back through to leave
- Close the door behind you, then open it again: it's a closet now, with a teleport gun on the pegs
- With the gun: hold trigger/pinch to aim the arc, release to teleport
- Once you've taken the gun, closing the door from inside brings your room back

The start page has a "Show hints for first-timers" checkbox (remembered per browser) that labels the trigger, the floor ring, and the doorknob.

## Desktop testing

`npm run http` serves plain HTTP on `localhost:5174`. Add `?emulate` to use the IWER Quest 3 emulator; it's exposed as `window.xrDevice`, and app state as `window.__door`.

## How the portal works

The doorway is an invisible plane that writes `1` into the stencil buffer. Outside, every world material only draws where stencil == 1, and a clipping plane drops world geometry on your side of the door. When you cross the doorway the test flips to stencil != 1, so the world is everywhere except the doorway, which shows your real room through passthrough.
