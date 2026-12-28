# AV2 DASH streams (22 December 2026)

`scripts/make_dash.py` splits an AV2 fragmented MP4 (output of `av2_mux`) into a DASH stream, for
the Shaka plugin. One representation per manifest, or several with `--ladder`
(`docs/content.md`).

## What the script does

- `init.mp4`: everything that precedes the first `moof` (`ftyp`, `moov`);
- `seg-<n>.m4s`: one `moof` + `mdat` pair per segment, bytes unchanged;
- `manifest.mpd`: `isoff-live` profile, `SegmentTemplate` + `SegmentTimeline`. The durations come
  from the fragments (`tfdt`, then durations from the `trun`, otherwise from the `tfhd`, otherwise
  from the `trex`). The script rejects non-contiguous segments, several tracks or an entry other
  than `av02`;
- `bandwidth`: bitrate of the heaviest segment, `moof` included.

## `codecs` string

The [av2-isobmff](https://github.com/AOMediaCodec/av2-isobmff) draft (commit `5e2d7a346571`,
"Codecs Parameter String") gives
`av02.<VERSION><unused><max_profile_idc><max_level_idx><max_tier>`, each field on one character
(0-9 then A-V for profile and level, `M` or `H` for the tier). Example from the draft: `av02.0000M`.

**Ambiguity and decision.** The `max_*` values are defined in the `au2C` box (in-band
configuration), which our files do not have. Our `av2C` (out-of-band configuration) carries the
sequence header. According to the draft, the `max_*` values must allow everything that the sequence
headers of the samples permit, and stay "as low as possible". With a single sequence header, they
are therefore its `seq_profile_idc`, `seq_level_idx` and `seq_tier`. We read them from the `av2C`,
and `unused` is 0.

The script rejects several sequence headers (multistream). The `max-ptl-example` example of the
draft shows that the maximum there is not numeric (profile 3 and profile 4 require a profile
higher than 4).

**Field order, verified in both implementations:**
1. `seq_header_id` (uvlc);
2. profile, on 5 bits;
3. `single_picture_header_flag`, on 1 bit;
4. level, on 5 bits;
5. tier, on 1 bit, present only if the level is at least 4.0 and the flag is zero.

The reading side, dav2d (`src/dav2d/src/obu.c`, `parse_seq_hdr`), and the writing side, AVM
(`av2/encoder/bitstream.c`, `av2_write_sequence_header_obu`),
agree on this order.

**Values obtained** on the kf16 streams: they match a reading done by hand in the `av2C`,
made before the script was written.

| Stream | Frames | Frame rate | Duration | `codecs` |
|---|---|---|---|---|
| Johnny 720p | 60 | 60 fps | 1.0 s | `av02.0004M` |
| ControlledBurn 720p | 60 | 30 fps | 2.0 s | `av02.0003M` |
| PedestrianArea 1080p | 60 | 25 fps | 2.4 s | `av02.0004M` |
| CrowdRun 1080p | 60 | 50 fps | 1.2 s | `av02.0005M` |

**Not verified**: no third-party tool produces this string yet to compare it with. `av2_mux` does
not compute it (`docs/mp4-av2.md`).

## Tests

`tests/test_make_dash.py` (unittest, standard library only):
- `codecs` string on crafted sequence headers:
  - level below 4.0, without a tier bit;
  - high tier;
  - single-picture flag;
  - uvlc identifier on several bits;
  - base-32 values;
  - OBU with extension;
- rejections: no header, two headers, non-zero `VERSION`;
- on the 4 kf16 streams:
  - `codecs`, duration, 4 segments and 60 frames;
  - **`init.mp4` + segments == original MP4, byte for byte**;
  - manifest read as XML: timeline from 0, total duration.

The byte-for-byte identity means that the decoding of the DASH segments is that of the original
MP4. This decoding is already compared with avmdec by `scripts/test_core_js.sh` (16 measurements,
0 mismatches).

## Reproduce

The kf16 streams cannot be produced from the public repository alone yet (`docs/core-js.md`,
"Reproduce").

```bash
python3 -I -m unittest discover -s tests -p 'test_*.py'   # kf16 streams required in work/mp4
python3 -I scripts/make_dash.py work/mp4/*_kf16.mp4       # → work/dash/<stream>/
```
