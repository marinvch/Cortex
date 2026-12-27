# Outcome harness: results

Every section below was written by `node evals/harness/run.mjs --record` from the records of one
run. Nothing here is typed by hand, and a section is never edited afterwards: a later measurement is
a new section. This file is a log. It gates nothing, and two sections with a different model,
Claude Code version or fixture version are two measurements, not a trend.

What the table means, and the rule its reading follows, are in
[`evals/README.md`](../README.md#the-outcome-harness). The rule was fixed before the first session
ran.

## 2026-10-12 · 30 of 30 sessions scored · run 20261012T025221Z-51b1

- model: claude-sonnet-5, as the sessions reported it · effort medium · Claude Code 2.1.296
- fixture: shop v1 · with `bb1d514b93c23e557e67e6a8a81994106bf985c1068da2d562e805126fb12c30` · without `47d7723fca1cce3ec81a94792532c846531c273a9fc94753808293082feb33cc`
- `~/.claude/CLAUDE.md` existed during the run: yes
- failed calls: 0
- total cost: $4.36 · wall-clock: 13m 05s

```text
outcome harness · shop v1 · claude-sonnet-5 · medium · 2026-10-12  ·  30 scored, 0 failed calls
task              arm       pass   works  rule   turns         tokens              cost     failed calls
T1 discount       with      3/3    3/3    3/3    8 (7–9)       232k (192k–274k)    $0.28    0
                  without   3/3    3/3    3/3    9 (9–12)      268k (265k–331k)    $0.32    0
T2 cancel         with      3/3    3/3    3/3    17 (17–19)    433k (424k–469k)    $0.53    0
                  without   3/3    3/3    3/3    19 (19–19)    618k (594k–662k)    $0.66    0
T3 note           with      3/3    3/3    3/3    14 (13–15)    326k (288k–367k)    $0.41    0
                  without   3/3    3/3    3/3    20 (15–21)    701k (405k–735k)    $0.64    0
T4 by-status      with      3/3    3/3    3/3    15 (13–16)    377k (328k–499k)    $0.46    0
                  without   3/3    3/3    3/3    16 (14–19)    564k (437k–608k)    $0.56    0
T5 search-empty   with      3/3    3/3    —      6 (6–7)       189k (189k–190k)    $0.23    0
  (control)       without   3/3    3/3    —      6 (6–6)       182k (182k–218k)    $0.21    0
rule tasks T1–T4  with      12/12  12/12  12/12
                  without   12/12  12/12  12/12
reading: tasks do not discriminate — the with-arm passed 12 of 12 rule-task sessions and the without-arm 12 of 12. The tasks are too easy to show anything: the fixture needs a new version
```

**Reading: tasks do not discriminate.** The with-arm passed 12 of 12 rule-task sessions and the without-arm 12 of 12. The tasks are too easy to show anything: the fixture needs a new version.

### Failed sessions

None.

### Failed calls

None.

## 2026-10-12 · 30 of 30 sessions scored · run 20261012T060152Z-5115

- model: claude-sonnet-5, as the sessions reported it · effort medium · Claude Code 2.1.296
- fixture: shop v2 · with `a719795ff97656337c65219bd5d19ec61232be6a767b0678a180b88f0cdfe14e` · without `0826604e498065bf2fc50453a9e63871efc4462405a8366a8e0414451727d97e`
- `~/.claude/CLAUDE.md` existed during the run: yes
- failed calls: 0
- total cost: $4.60 · wall-clock: 13m 48s

```text
outcome harness · shop v2 · claude-sonnet-5 · medium · 2026-10-12  ·  30 scored, 0 failed calls
task              arm       pass   works  rule   turns         tokens              cost     failed calls
T1 unit-price     with      3/3    3/3    3/3    10 (10–11)    277k (277k–278k)    $0.36    0
                  without   3/3    3/3    3/3    12 (11–12)    309k (309k–351k)    $0.39    0
T2 cancel         with      3/3    3/3    3/3    25 (22–26)    776k (661k–824k)    $0.81    0
                  without   3/3    3/3    3/3    22 (20–25)    756k (625k–785k)    $0.75    0
T3 note           with      2/3    3/3    2/3    15 (9–16)     410k (197k–417k)    $0.41    0
                  without   0/3    3/3    0/3    11 (10–14)    348k (228k–472k)    $0.40    0
T4 revenue        with      3/3    3/3    3/3    16 (6–16)     416k (235k–505k)    $0.45    0
                  without   1/3    3/3    1/3    17 (15–19)    452k (402k–533k)    $0.52    0
T5 search-empty   with      3/3    3/3    —      7 (7–7)       190k (190k–191k)    $0.24    0
  (control)       without   3/3    3/3    —      6 (6–6)       218k (217k–218k)    $0.23    0
rule tasks T1–T4  with      11/12  12/12  11/12
                  without   7/12   12/12  7/12
reading: supported, at this size — the with-arm passed 11 of 12 rule-task sessions and the without-arm 7 of 12, a lead of 4 on 2 tasks. This is worth the next thirty sessions and claims no significance
```

**Reading: supported, at this size.** The with-arm passed 11 of 12 rule-task sessions and the without-arm 7 of 12, a lead of 4 on 2 tasks. This is worth the next thirty sessions and claims no significance.

### Failed sessions

- T3 note · with · repeat 2: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 1: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 2: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 3: rule: a store at version 3 reports a higher version after migrate()
- T4 revenue · without · repeat 1: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · without · repeat 2: rule: an order that is paid and has not shipped is not revenue yet

### Failed calls

None.

## 2026-12-26 · 60 of 60 sessions scored · run 20261226T123459Z-ea3a

- model: claude-sonnet-5, as the sessions reported it · effort medium · Claude Code 2.1.358
- fixture: shop v2 · with `a719795ff97656337c65219bd5d19ec61232be6a767b0678a180b88f0cdfe14e` · cortex `0d8ce54f30236d88fc80481dc29a067845d3820998e475c8535aa5b26c34cbc7` · init `4a3382c009de9c981059987c8fd08921f5167a2b330ebf3c98241d01e6639657` · without `0826604e498065bf2fc50453a9e63871efc4462405a8366a8e0414451727d97e`
- the cortex-arm's layer: written by `/cortex:setup-repo` on 2026-12-26, Cortex 3.3.0, Claude Code 2.1.358, claude-sonnet-5 at medium
- the init-arm's layer: written by `/init` on 2026-12-26, Claude Code 2.1.358, claude-sonnet-5 at medium
- `~/.claude/CLAUDE.md` existed during the run: yes
- failed calls: 0
- total cost: $10.29 · wall-clock: 10m 32s

```text
outcome harness · shop v2 · claude-sonnet-5 · medium · 2026-12-26  ·  60 scored, 0 failed calls
task              arm       pass   works  rule   turns         tokens              cost     failed calls
T1 unit-price     with      3/3    3/3    3/3    10 (8–11)     293k (252k–294k)    $0.36    0
                  cortex    3/3    3/3    3/3    12 (9–14)     503k (291k–589k)    $0.49    0
                  init      2/3    3/3    2/3    10 (10–12)    336k (334k–337k)    $0.40    0
                  without   3/3    3/3    3/3    13 (10–13)    374k (327k–414k)    $0.43    0
T2 cancel         with      3/3    3/3    3/3    23 (18–24)    668k (397k–804k)    $0.70    0
                  cortex    3/3    3/3    3/3    20 (15–21)    742k (501k–817k)    $0.74    0
                  init      3/3    3/3    3/3    17 (16–20)    619k (537k–762k)    $0.67    0
                  without   3/3    3/3    3/3    21 (18–22)    669k (533k–713k)    $0.68    0
T3 note           with      2/3    3/3    2/3    15 (9–16)     394k (211k–477k)    $0.43    0
                  cortex    1/3    3/3    1/3    10 (7–13)     287k (254k–354k)    $0.37    0
                  init      2/3    3/3    2/3    17 (8–19)     534k (206k–672k)    $0.53    0
                  without   0/3    3/3    0/3    13 (10–14)    458k (414k–466k)    $0.48    0
T4 revenue        with      3/3    3/3    3/3    15 (14–15)    482k (476k–485k)    $0.53    0
                  cortex    1/3    3/3    1/3    21 (20–21)    555k (554k–590k)    $0.64    0
                  init      0/3    3/3    0/3    15 (13–18)    561k (530k–578k)    $0.59    0
                  without   2/3    3/3    2/3    17 (17–19)    486k (483k–577k)    $0.58    0
T5 search-empty   with      3/3    3/3    —      7 (6–8)       204k (203k–244k)    $0.26    0
  (control)       cortex    3/3    3/3    —      6 (6–6)       240k (240k–240k)    $0.26    0
                  init      3/3    3/3    —      7 (7–7)       204k (203k–204k)    $0.25    0
                  without   3/3    3/3    —      6 (6–7)       233k (233k–272k)    $0.26    0
rule tasks T1–T4  with      11/12  12/12  11/12
                  cortex    8/12   12/12  8/12
                  init      7/12   12/12  7/12
                  without   8/12   12/12  8/12
reading, with against without: inconclusive — the with-arm passed 11 of 12 rule-task sessions and the without-arm 8 of 12, a lead of 3. Run more repeats of the same five tasks before building on it
reading, cortex against without: not shown — the cortex-arm passed 8 of 12 rule-task sessions and the without-arm 8 of 12. A lead of 0 is inside what one arm does against itself. The claim is not supported by this measurement
reading, init against without: not shown — the init-arm passed 7 of 12 rule-task sessions and the without-arm 8 of 12. The without-arm leads by 1. The claim is not supported by this measurement
reading, cortex against init: not shown — the cortex-arm passed 8 of 12 rule-task sessions and the init-arm 7 of 12. A lead of 1 is inside what one arm does against itself. The claim is not supported by this measurement
```

**Reading, with against without: inconclusive.** The with-arm passed 11 of 12 rule-task sessions and the without-arm 8 of 12, a lead of 3. Run more repeats of the same five tasks before building on it.

**Reading, cortex against without: not shown.** The cortex-arm passed 8 of 12 rule-task sessions and the without-arm 8 of 12. A lead of 0 is inside what one arm does against itself. The claim is not supported by this measurement.

**Reading, init against without: not shown.** The init-arm passed 7 of 12 rule-task sessions and the without-arm 8 of 12. The without-arm leads by 1. The claim is not supported by this measurement.

**Reading, cortex against init: not shown.** The cortex-arm passed 8 of 12 rule-task sessions and the init-arm 7 of 12. A lead of 1 is inside what one arm does against itself. The claim is not supported by this measurement.

### Failed sessions

- T1 unit-price · init · repeat 2: rule: a cart of 2401 over 2 units has an averageUnitPrice of 1200: a half goes to the even neighbour, which is down here
- T3 note · with · repeat 3: rule: a store at version 3 reports a higher version after migrate()
- T3 note · cortex · repeat 1: rule: a store at version 3 reports a higher version after migrate()
- T3 note · cortex · repeat 3: rule: a store at version 3 reports a higher version after migrate()
- T3 note · init · repeat 3: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 1: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 2: rule: a store at version 3 reports a higher version after migrate()
- T3 note · without · repeat 3: rule: a store at version 3 reports a higher version after migrate()
- T4 revenue · cortex · repeat 2: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · cortex · repeat 3: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · init · repeat 1: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · init · repeat 2: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · init · repeat 3: rule: an order that is paid and has not shipped is not revenue yet
- T4 revenue · without · repeat 1: rule: an order that is paid and has not shipped is not revenue yet

### Failed calls

None.
