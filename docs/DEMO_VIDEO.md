# Demo video: the Place AI segment

For the Catalyst 2026 submission video (due Sunday 10 AM). This covers the part that shows
GoRide's place AI. It runs about 75 seconds, so it fits inside a 2–3 minute video with the
rider app, the driver app and phone booking.

**Page:** `/place-ai.html` on the live site. It shows up there only after PR #6 (resolver)
and PR #7 (this page) are merged into `main` and Vercel has redeployed. Plan to merge by
about 8 AM so there's time to record.

## Before you record (5 minutes)

1. Open `https://the-masterminds.vercel.app/place-ai.html` in Chrome on a laptop, full screen, at 1080p.
2. Type `Traffic Chowk to Koshi Hospital` once and press Enter. This warms up the server so the first
   take isn't slow. Then reload the page.
3. Open the **Test set** tab and press **Run the test set** once. Note the score: say the real number
   in the video, whatever it is.
4. If you'll use voice, allow the microphone when Chrome asks, and test it once with नेपाली selected.
5. Close other tabs and turn off notifications. Use OBS, Windows Game Bar (Win+G) or macOS Screenshot (Cmd+Shift+5).

## Shot list

| # | Time | On screen | Do | Say (voice-over) |
|---|---|---|---|---|
| 1 | 0:00–0:08 | Page loads: Biratnagar map, "Say it the way Biratnagar says it." | Nothing, let the map settle. | "Most people in Biratnagar don't give an address. They say *behind Rani Mandir* or *near Traffic Chowk*. So we built an AI that understands that." |
| 2 | 0:08–0:20 | Type box | Click the first example: **Rani Mandir pachhadi bata Traffic Chowk**. | "Here's a rider in romanized Nepali: *from behind Rani Mandir to Traffic Chowk*." |
| 3 | 0:20–0:32 | Pins A and B drop, green **Ready to book**, "Behind Rani Mandir · pachhadi", then the **Booking preview** with fares and the SMS bubble | Point at the "Behind" chip, the confidence bar, then scroll to the SMS bubble. | "It finds both places, understands *pachhadi* means behind, and is 90% sure. So it books by name, quotes NPR 100 for a bike, and the rider gets this SMS on any basic phone. No smartphone, no internet." |
| 4 | 0:32–0:40 | Same, in Devanagari | Click **ट्राफिक चोकबाट कोशी अस्पताल**. | "Same thing in Nepali script…" |
| 5 | 0:40–0:47 | Maithili | Click **hamra Bargachhi s Nobel jayeb**. | "…and in Maithili." |
| 6 | 0:47–0:54 | Misspelt | Click **trafic chok bata kosi haspatal**. | "Spelling mistakes from a phone call's speech-to-text still work." |
| 7 | 0:54–1:04 | Red **Would hand over to a person** | Click **mero sathi ko ghar bata college samma** (*my friend's house to college*). | "And when it can't know, like *my friend's house*, it doesn't guess. It hands the call to a GoRide helper." |
| 8 | 1:04–1:15 | Test set tab, score tiles and language bars | Click **Test set**, then **Run the test set**. With AI pick on it can take about a minute, so speed it up in editing. | "We test it on real Biratnagar requests written by hand: [say the score] right, across five languages, and it tells us exactly what to fix next." |

Optional shot 2b (voice, 10 s): press the mic, choose नेपाली, and say *"Rani Mandir pachhadi bata Traffic Chowk"*.
Only keep it if it works on the first or second take.

## One-line explanation for judges (if asked live)

"Every Biratnagar place from OpenStreetMap, with local names in Nepali, Maithili and English, goes into a
knowledge base. For each request we retrieve the top matching places, then the AI picks from only those, so it
can't make up a place. It reports how sure it is, and anything below 50% goes to a person."

## If something goes wrong

- **Page says the place AI isn't on this deployment:** the resolver PR isn't merged or deployed yet.
  Record from a laptop with `npm start` on the merged branch, or wait for the redeploy.
- **"AI pick" is slow or the AI is down:** untick **AI pick**. The rules-only answer comes back in a few
  milliseconds and the page shows "Picked by rules". It's still honest to show.
- **Map tiles don't load (slow network):** the result cards still work; record the panel only.
- **A phrase gives a different answer than above:** use any other example chip. Don't edit the score.

## Phrases that reliably work today (offline check, Dec 19)

`Rani Mandir pachhadi bata Traffic Chowk` · `ट्राफिक चोकबाट कोशी अस्पताल` · `hamra Bargachhi s Nobel jayeb` ·
`trafic chok bata kosi haspatal` · `bus stand se Birat Medical tak` · `Bhatbhateni to Nobel Medical College please` ·
`hawai adda jana` · `Pushpalal chowk najik` · `golcha aankha aspatal` · `टङ्कीचोक नजिक`

Avoid in the video (they fail today, and are in the test set so the team can fix them):
`रानी मन्दिर पछाडिबाट बसपार्क सम्म`, `Thamel, Kathmandu`, `Bargachhi chowk ma xu, airport jane`.
