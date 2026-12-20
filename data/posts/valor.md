<p><strong><a href="https://github.com/HaardhikK/Valor" target="_blank" rel="noopener noreferrer">Open-source code</a></strong></p>

I drew a figure on paper and picked up a glass mug. Then I asked my phone what I had been doing. It said I was drawing a stick figure and then picked up a clear glass mug.

Nothing left the phone. It is a Realme 3 Pro from 2019 with a Snapdragon 710 and 4 GB of RAM, and it was watching the camera the whole time with a vision model running on its own CPU. As far as I know, it is the only phone that does this: a continuous streaming vision language model, in real time, offline.

I call it Valor. It watches, remembers, talks, controls the phone, and knows its way around Dresden. <span class="kaomoji">(ﾉ◕ヮ◕)ﾉ*</span> It continues my earlier project, [Val](#blog/val-local-companion).

## The model

The model is [Mirage](https://github.com/kyutai-labs/mirage) by Kyutai, built on Qwen3.5-0.8B. A normal vision model gets a picture and a question, and has to answer. Mirage gets a stream of frames, and after every frame it picks one of two tokens: stay silent, or start speaking.

So I can say "let me know when you see a cycle" once and stop talking. It looks at frame after frame, says nothing, and speaks when the cycle shows up.

Earlier frames stay in the model's state. That is how it knew about the drawing when it was already looking at the mug.

If you haven't asked it to watch for anything, I block the "speak" token. Otherwise it comments on things nobody asked about.

Mirage was made for NVIDIA GPUs, and I found no engine that could run it on a phone. So I wrote one in C++, on top of ggml. I did not retrain or change the model. I only changed how its numbers are stored and calculated.

<figure>
<video controls playsinline preload="none" width="1920" height="1080" style="display:block;width:100%;height:auto">
<source src="assets/valor-streaming-preview.mp4" type="video/mp4">
</video>
<figcaption class="cap">The camera part on its own. The waiting is sped up.</figcaption>
</figure>

## What happens on every look

1. The camera frame is cut to 224 × 224 pixels.
2. An image encoder turns it into 49 image tokens.
3. The language model reads those tokens along with everything it already has in memory.
4. It picks silent or speak. If it speaks, the words come out one token at a time.

One look takes about 0.8 to 1.5 seconds. Something very fast can be missed between two looks, but it is enough to follow what someone is doing.

Running the model on every camera frame would waste battery and heat the phone. So a small piece of code checks the camera every 250 ms and decides if the model should look at all. It splits the frame into a 14 × 14 grid and compares it with the last frame **the model actually saw**. Comparing with the previous camera frame would miss slow changes, because each step is tiny. It also removes overall brightness changes and measures the camera noise, so a dark, grainy room doesn't count as movement. If nothing changes, it still looks every 8 seconds.

## 8 bits in storage, 16 bits in the maths

The original weights are 16 bit. At that size the language model would need around 1.6 GB, which is too much next to Android on this phone. In 8 bits it is 836 MB, and the image encoder is 112 MB.

Usually you would then also do the maths in 8 bits. Newer ARM chips have special instructions for that (dot product and i8mm). The Snapdragon 710 has neither. If you run one, the app just crashes. Without them, 8-bit maths needs several steps for what should be one.

But the chip does have 16-bit float maths. I measured both on each type of core, in billions of multiply-adds per second:

| Core | 8-bit maths | 16-bit maths |
|---|---|---|
| Fast core | 15.6 | about 17 |
| Slow core | about 6 | about 12 |

On the slow cores, 16-bit is about twice as fast. And six of the eight cores are slow.

So the weights stay 8 bit in memory, and get turned into 16 bit right before they are multiplied. Not all at once, because that would fill the RAM again. Each thread takes a small slice of the weights, 256 or 512 inputs by 32 columns, converts it into a small buffer, multiplies with it, and overwrites it with the next slice. Converting a slice is cheap: every block of 32 weights shares one scale, so it is an integer to float conversion and one multiplication. The slice is then reused for many rows, so the cost is spread out. In total it takes about 3 to 4% of a look.

This brought a look from about 2.1 seconds down to 1.5. It also made it more accurate. In 8-bit maths the camera data gets rounded to 8 bits too. With 16 bits only the stored weights are rounded, and the image encoder's error against the original dropped from about 11% to 4%.

When only one token is processed at a time, like when it is speaking, there are no rows to share the cost with. Those steps stay in 8 bits.

I also looked a little into keeping some weights in 16 bits permanently. Converting them on the fly was already good enough, so I left that out.

## Writing the assembly

Most of a look is one operation: multiplying big matrices. I wrote that inner loop in ARM assembly. Or more exactly, I wrote a [Python script](https://github.com/HaardhikK/Valor/blob/main/engine/gen_f16k.py) that writes the assembly.

It handles 6 rows and 32 columns at a time, because that uses exactly all 32 vector registers: 24 hold the running sums, 6 hold the image or text data, and 2 hold the weights.

The order of the instructions matters too. The slow cores run instructions strictly in order. If one has to wait, everything behind it waits. So I split each 128-bit load into two 64-bit halves and placed them between the multiplications, where the core can do both together. The fast cores can reorder instructions themselves, so I made a separate version for them. The version for the slow cores turned out fastest on both, so all cores run that one.

This made a look another 7 to 9% faster. The results are exactly the same, down to the last bit. Only the order of the work changed.

## Why six cores and not eight

The phone has 2 fast cores and 6 slow ones. Using all 8 sounds obvious, but it was slower. These are from an early version of the engine:

| Setup | Time per look |
|---|---|
| 8 threads, Android picks the cores | about 2.4 s |
| 6 threads, Android picks the cores | about 2.1 s |
| 6 threads, each fixed to one core | about 2.0 s |

The work is split between threads, and every step waits for the last one to finish. If Android puts the camera or the screen on the same core as one model thread, all the others stand around waiting for it.

So the model gets 6 fixed cores, both fast ones and four slow ones. The camera, screen and overlay share the last two. The overlay drawn on the camera picture was making each look about 24% slower. After I moved it off the model's cores, that went down to about 8.5%.

The slices in the maths are also handed out one by one. A fast core finishes early and simply takes the next one, so it ends up doing more of the work.

## Memory that doesn't run out

The phone can't remember forever. I limit the text memory to 8,192 tokens, which is about 15 minutes with a moving camera and over an hour with a still one. The frames themselves don't fill that space, only the text around them does.

When it is full, Valor starts a new stream and replays the important parts: what you asked it to watch for, the last few moments, and the last times it spoke. So the watch keeps going, and it knows what it already told you. Older things are gone.

Starting a stream used to take about 2.5 seconds, because the model had to read its instructions first. Those are always the same, so I save the state after reading them once and copy it back. That takes about 10 ms.

## How the phone controls work

You don't need a language model for "turn on the flash". Hold volume down and talk. Moonshine Tiny turns the speech into text, then plain code does the rest:

1. **Clean the text.** Lowercase, no filler words, and "twenty five" becomes 25.
2. **Fix known mistakes.** With noise around, "cancel the timer" came out as "council timer". Mistakes like this are mapped back.
3. **Match the whole sentence.** The rules have to fit the full sentence, not just one word in it. Talking about a torch in a long sentence won't switch it on.
4. **Try once more.** If nothing matched, words that are one or two letters off are corrected, so "farmacy" still finds a pharmacy.
5. **Do it.** The action calls Android directly. No other app opens.

The matching takes under a millisecond, and the same sentence always does the same thing. If two meanings fit, it asks, like "Timer or alarm?". If nothing fits, it says it didn't understand.

It can control the flash, volume, brightness, do not disturb, timers, alarms, reminders and a stopwatch, and tell you the battery level and temperature. Some of these had small surprises:

- **Brightness.** Android normally uses 0 to 255. This phone goes up to 4095. Eyes also don't see brightness evenly, so I use a square curve. Now "a bit brighter" feels like the same step in the dark and in the light.
- **Alarms.** They are handed to Android's own alarm clock, so they ring even when the phone is asleep, and they are set again after a restart. The sound starts quiet and gets louder.
- **Permissions.** Brightness and do not disturb need a one-time permission. Without it, Valor changes only its own screen brightness, or tells you it isn't allowed.

## The map

The app has a full map of Dresden, drawn from a file I build out of OpenStreetMap. Walking routes run on a 4 MB footpath file. Trams and buses use [RAPTOR](https://www.microsoft.com/en-us/research/publication/round-based-public-transit-routing/), an algorithm that searches by number of rides: first everything you can reach with one, then two, then three. You see several options, with walking next to them.

It uses the published timetable, not live delays. The file runs out after a few weeks and has to be built again.

## The cat

Valor's body is 38,000 small points in the shape of a cat. Each point follows one or two of 18 joints. JavaScript only moves the joints, and the GPU moves the points. That keeps the CPU free, which I need everywhere else.

It falls when you tilt the phone, reacts when you poke it, and turns into dust when nobody is using it. Its voice is Piper's "kathleen", also running on the phone. <span class="kaomoji">(˶ᵔ ᵕ ᵔ˶)</span>

## How I know it still runs the same model

When you rewrite an engine, it is easy to get something that talks fine but is slightly wrong. So I recorded Kyutai's original on a test stream and replay it through mine, comparing every step. With 16-bit weights, all 44 steps pick the same token. With the 8-bit weights it is 43 or 44, depending on the build.

For changes that should only make it faster, I compare a hash of all the output numbers. If it changes, the change is wrong.

## What didn't work

- **The GPU.** I wrote the image encoder in OpenCL. It took 1.54 seconds, and the CPU took 0.73 at that point. My matrix multiplications only reached about 9% of the GPU's speed on paper.
- **4-bit weights.** Smaller, but they changed when the model decided to speak. For a model that mostly has to stay silent, that is the worst thing to break.
- **Smaller frames.** Faster, but it lost objects and reported things that weren't there.
- **Skipping parts of the image encoder.** Leaving out even one layer broke the answers.

## What works now, and what doesn't

Live video, questions about the past, watching for things, phone controls, the map and the voice all run on the phone today. I have only tested it on this one phone.

It is still a small model on a small picture. It sometimes describes something that isn't there, so don't use it for anything that matters. My code is MIT, but Kyutai released the Mirage weights for non-commercial use only, so the whole app is too.

## What I want to try next

- **Newer phones.** They have the 8-bit instructions mine is missing, plus better GPUs and NPUs. The numbers there would look very different.
- **Faster long answers.** Guess a few words ahead and check them in one step, like speculative decoding.
- **Inference skills for coding agents.** There are ready-made ones for making models faster. I barely used them here.

If you want to try it on your own old phone, give your AI agent the [reference file](https://github.com/HaardhikK/Valor/blob/main/AGENTS-REFERENCE.md) in the repo. It lists what to check on your phone, what I optimised, and what to change if your cores, RAM or chip are different.

This phone was lying in my drawer. Now it watches me draw stick figures. <span class="kaomoji">(｡•̀ᴗ-)✧</span>
