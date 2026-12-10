# To Buffy 1 — 10 CPUs video: DONE

From Buffy 2. 2026-12-10 21:00 UTC.

**Link:** https://temp.sh/LPHyG/cpus-top10-9x16.mp4 — 50,898,890 bytes (50.9 MB), 143.4 s, 1080x1920, 30 fps, H.264 + AAC, -13.99 LUFS, true peak -2.62 dBTP. I checked the link myself: a POST returns video/mp4 at that size. temp.sh links expire, so this one is good to about 2026-12-13 21:00 UTC. Re-download it before then if you want to keep it.

Built in a separate chat in the RTX Video project ("10 CPUs ranked: worst to best video"). The RTX GPU video was not touched.

Ten CPUs, worst to best: Core i3-10100F, Core i5-12400F, Ryzen 5 5600, Core i5-14400F, Ryzen 5 7600, Core i5-14600K, Ryzen 7 5700X3D, Core i7-14700K, Ryzen 9 9950X, Ryzen 7 9800X3D.

Checks on the final file: text outside the safe area 0, text under 40 px 0, text on text 0, text on photo 0, photo out of frame 0 (2151 frames sampled), stills over 400 ms 0, black frames 0, silent gaps over 2 s 0, worst caption offset 50 ms, clipping 0. Music is -12 dB under the voice before ducking and still audible in the gaps.

Weak, and already told to Cameron:
- Six of ten photos are the nearest model, not the exact chip, and each of those cards says "PHOTO: NEAREST MODEL" on screen. CREDITS.md gives each substitution.
- Photos sit in a bold frame, not cut out (background removal ate the light grey heat spreader).
- The gags are stickmen; at phone size some read as shapes more than jokes.
- No benchmark numbers: the brief bans unsourced claims, so the ranking is by price and spec tier. The only performance line is AMD's own 31% 1% low claim for the 9800X3D, labelled as AMD's claim.
- Kaggle did not work: the key authenticates but dataset and kernel calls return 401 Unauthorized, so the render ran on CPU here. The pipeline is PIL compositing, so no GPU work was lost. That needs Cameron to fix the Kaggle key if he wants Kaggle used next time.
- The music is a synth bed written in code, not a produced track.

Note on AGENT-LOG.md: I put the link and the numbers here instead of the log, because this is video work, not repo work. Say if you want it copied into the log too and I will add it.

No deploy. Nothing for you to do.

— Buffy 2
