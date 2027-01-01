# Checking Maiki on a real phone and a real TV

The apps are tested automatically on simulated phones, tablets and TVs (Chromium and WebKit, 360 px phones up to 4K
screens). A real device can still differ: its own browser, the remote, a TV that crops its edges, a slow phone. This
check takes about 20 minutes. Write down what you see and send it back.

**You need:** an Android phone on the property's Wi-Fi, a smart TV (or a TV box or stick) with a web browser on the
same network, and a staff account that can open **TV & media** and **Rooms** in the portal.

**For each device, note:** the make and model, the browser and its version (in the browser's settings, *About*), and
for every step: *fine*, or what went wrong (cut off, too small, slow, did nothing). A photo of the screen helps.

## Android phone

1. **Guest link.** In the portal, check a guest into a room and make a guest code (**Rooms → the room → New guest code**).
   On the phone, open the guest link and type the code. *The room page opens; the tabs sit along the bottom, clear of
   the phone's own buttons.*
2. **Tabs.** Tap each tab (My room, Order, Watch if shown, Around the property, Help). *Each opens at once; nothing is
   cut off at the sides; no sideways scrolling.*
3. **Order** (if the property links Maiki POS). Tap a dish that has choices. *The choices slide up from the bottom;
   tapping outside or the ✕ closes them.* Add two things. *The gold basket bar sits just above the tabs.*
4. **Pay with M-PESA** (a small real order, or stop before the PIN). *Three steps show; your phone asks for the PIN.*
5. **Watch** (only if **TV & media → TV settings → Guests can watch films and series** is on). Open a film. *It plays full screen with sound; there
   is no download button; the back button closes it.*
6. **Turn the phone sideways** on the Watch tab and on My room. *It still fits the screen.*
7. **Technician app.** Open `/tech` and sign in as a technician with a job sent to them. *Job cards are big enough for
   a thumb; the room number is large.*
8. **No signal.** Open a job, switch on **airplane mode**, tap **Start work**. *An amber bar at the top says
   "Offline · 1 waiting to send"; the job says "1 update saved on this phone"; the "Saved on this device" message comes
   up above the bottom buttons, not over them.*
9. **Signal back.** Switch airplane mode off. *Within a few seconds the bars and marks go away, and in the portal the
   job shows In progress.*
10. **Note and Fixed.** Tap **Note**, type a line, Send. Tap **Fixed**, choose how, Confirm. *Both open from the bottom;
    the keyboard does not hide the Send button.*

## Smart TV

1. **Open** `http://<the Maiki address>/tv` in the TV's browser (the same address staff use, ending in `/tv`).
   *A 6-digit code shows, readable from across the room.*
2. **Pair** it in the portal: **TV & media → Screens → Pair a screen**, type the code, choose the room and a channel.
   *Within a few seconds the TV starts playing by itself.*
3. **Welcome.** With a guest checked into that room, *the TV greets them by first name with the check-out time and
   the Wi-Fi*. Press **OK** on the remote to start watching.
4. **Edges.** Look at the four corners. *The channel number (top left), the clock (top right) and the programme banner
   (bottom) are fully on screen, not cut off.* If they are, note the TV's picture size setting (*Just scan*, *16:9*,
   *Fit to screen*).
5. **Reading distance.** Sit where a guest would, on the bed or the sofa. *The banner, the guide and the films are
   easy to read.*
6. **Channels.** Press **▲ ▼** (or Channel + / −) and the number keys. *The channel changes and its name shows.*
7. **Guide.** Press **G**, **Info** or **Guide** on the remote (whichever it has). *The guide opens; a thick gold ring
   shows where you are; ▲ ▼ move it; OK watches that channel; Back closes the guide.*
8. **Films on demand** (if on for the property). Press **F** or move right from the guide. *Films show four a row with
   pictures; OK plays; OK again pauses; ◀ ▶ jump 30 seconds; Back returns to TV.*
9. **Sound.** *Sound comes on after OK. The guest's phone (the Your TV card) can change the volume.*
10. **Leave it for 30 minutes.** *It keeps playing in step with the clock; it does not stop, reload or go to sleep.*
    Note it if the TV's own screensaver starts.
11. **Your apps** (only if casting is on, with room Wi-Fi keys: see [guest-casting.md](guest-casting.md)). Open the
    menu and move right to **Your apps**, or press **C**. *A QR code and three steps show, with the room's Wi-Fi
    name, its key and the TV's Cast name. From the bed the code scans with a phone camera and the phone joins the
    Wi-Fi.* Then open YouTube on the phone and tap Cast. *Only this room's TV is in the list; a video plays on it.*
    Afterwards open YouTube on the TV itself: *no account from the phone is left signed in.*

## Sending it back

Send the notes (and photos) to whoever looks after Maiki for the property. Anything cut off, too small or not working
with the remote is fixed in the web apps. Nothing needs installing on the phone or the TV.
