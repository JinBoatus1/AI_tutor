import {
  AskTutor,
  Callout,
  Checkpoint,
  Eq,
  Figure,
  LessonShell,
  M,
  NotesLink,
  PracticeProblem,
  type LessonSectionDef,
} from "../LessonShell";
import type { LessonProps } from "../types";
import {
  BudgetFigure,
  DiscoveriesFigure,
  ErrorTable,
  PowerLab,
  RatioFigure,
  ReturnsFigure,
  ThresholdFigure,
} from "./figures";
import figure1 from "./lecture8-figure1.png";

/**
 * IEOR 4709 Lecture 8 as a full-page lesson: the likelihood ratio test, told through one
 * question — is a stock's mean daily return zero? Every number is checked in lrtLesson.test.ts.
 */
/** The question the "Ask the tutor" section sends; the notes answer it on pages 4–5. */
export const TUTOR_QUESTION =
  "In the example after Lemma 4.1, the notes write c = k′/(μ₁ − μ₀), which seems to depend on μ₁. " +
  "Why does the final rule, reject when x̄ ≥ μ₀ + σ·z₁₋α/√n, not depend on μ₁?";

export default function LrtLesson({ onOpenNotes, onAskTutor, onSectionChange, unlockAll }: LessonProps) {
  const sections: LessonSectionDef[] = [
    {
      id: "question",
      gate: "lrt-1",
      title: "A 0.21% edge: real, or luck?",
      body: (
        <>
          <p>
            A strategy returned an average of <strong>0.21% a day</strong> over its last 100 trading days. Before anyone puts money
            behind it, one question matters: is its true mean return <M>{"\\mu"}</M> above zero, or did it just have a lucky
            stretch?
          </p>
          <Figure
            title="Figure 1 · One hundred days of returns"
            caption={
              <>
                Each bar is one day's return (simulated with <M>{"\\sigma = 1\\%"}</M>). The teal line is the sample mean, 0.21%;
                the dashed line is "no edge". The mean you care about is a sliver next to the day-to-day noise.
              </>
            }
          >
            <ReturnsFigure />
          </Figure>
          <p>
            Daily returns swing by about 1% either way, so the average of 100 of them still wobbles by about{" "}
            <M>{"1\\%/\\sqrt{100} = 0.1\\%"}</M>. An average of 0.21% is two of those wobbles above zero: suggestive, not
            obviously decisive. We need a <strong>rule</strong> that turns data into a decision, and a way to say how good the
            rule is.
          </p>
          <Callout kind="why">
            <p>
              This is how you judge a fund manager, a backtest or a trading signal: does it earn a real return, or would luck
              alone produce a record like this? The same machinery later tests regression coefficients (is a fund's CAPM
              alpha zero?), autocorrelations and volatility clustering.
            </p>
          </Callout>
          <p>
            Lecture 8 sets the problem up the same way (<NotesLink page={1}>notes, page 1</NotesLink>). Throughout this lesson we
            model the 100 returns as i.i.d. <M>{"N(\\mu, \\sigma^2)"}</M> with <M>{"\\sigma = 1\\%"}</M> known, and compare
          </p>
          <Eq>{"H_0:\\ \\mu = 0 \\qquad\\text{versus}\\qquad H_1:\\ \\mu = 0.1\\%\\text{ per day}."}</Eq>
          <Checkpoint
            id="lrt-1"
            prompt={
              <>
                Why can't we simply say "<M>{"\\bar x = 0.21 > 0"}</M>, so the edge is real"?
              </>
            }
            choices={[
              {
                text: "Because x̄ itself is random: with μ = 0 it still lands near ±0.1 or beyond quite often",
                correct: true,
                feedback: "x̄ has its own spread, σ/√n = 0.1. The question is whether 0.21 is unusual for a world with μ = 0.",
              },
              {
                text: "Because 0.21% is too small to matter financially",
                feedback: "0.21% a day is huge if real (over 50% a year). Size is not the issue; noise is.",
              },
              {
                text: "Because the sample mean is a biased estimator",
                feedback: "X̄ is unbiased for μ. The problem is its variability, not bias.",
              },
            ]}
          />
        </>
      ),
    },
    {
      id: "errors",
      gate: "lrt-2",
      title: "A test is a rule, and it can be wrong two ways",
      body: (
        <>
          <p>
            A test chooses a <strong>rejection region</strong> <M>{"R"}</M>: if the data land in <M>{"R"}</M>, reject{" "}
            <M>{"H_0"}</M>. Whatever <M>{"R"}</M> you choose, two different mistakes are possible.
          </p>
          <Figure title="Figure 2 · The two errors">
            <ErrorTable />
          </Figure>
          <p>
            The two error rates pull against each other. Make <M>{"R"}</M> bigger and you raise false alarms but miss less;
            make it smaller and the reverse. So the convention is to <strong>fix</strong> the false-alarm rate first, the{" "}
            <em>size</em> or <em>significance level</em> <M>{"\\alpha"}</M> (say 5%), and only then ask for the most power.
          </p>
          <Callout kind="key">
            <p>
              The hypotheses are not symmetric. <M>{"\\alpha"}</M> is controlled; <M>{"\\beta"}</M> is whatever the data allow.
              That is why "not rejecting <M>{"H_0"}</M>" is never the same as "accepting <M>{"H_0"}</M>".
            </p>
          </Callout>
          <p>
            See <NotesLink page={2}>notes, pages 2–3</NotesLink> for the formal definitions with <M>{"\\sup_{\\theta\\in\\Theta_0}"}</M>.
          </p>
          <Checkpoint
            id="lrt-2"
            prompt="A test at α = 5% does not reject H₀: μ = 0. What may you conclude?"
            choices={[
              {
                text: "The mean is 0, with 95% confidence",
                feedback: "α bounds false alarms only. It says nothing about how likely H₀ is when you keep it.",
              },
              {
                text: "The data are not strong enough evidence against μ = 0",
                correct: true,
                feedback: "Exactly. A real edge can still be missed with probability β, which can be large (section 7).",
              },
              {
                text: "There is a 95% chance H₀ is true",
                feedback: "Frequentist tests never assign a probability to H₀ itself.",
              },
            ]}
          />
        </>
      ),
    },
    {
      id: "picture",
      gate: "lrt-3",
      title: "Picture the rule: two curves and one line",
      body: (
        <>
          <p>
            Since the data enter through the average, draw what <M>{"\\bar X"}</M> looks like in each world. Under either
            hypothesis it is normal with standard error <M>{"\\sigma/\\sqrt n = 0.1"}</M>; only the centre differs. Build the
            picture one step at a time:
          </p>
          <Figure
            title="Figure 3 · Building the test, step by step"
            caption="Step through 1 → 4, then drag c. The red and amber areas are the two error probabilities from Figure 2."
          >
            <ThresholdFigure />
          </Figure>
          <p>
            Every candidate test of the form "reject when <M>{"\\bar x \\ge c"}</M>" is one position of the line. The size
            condition picks the position: we need the red area to equal <M>{"\\alpha"}</M>.
          </p>
          <Checkpoint
            id="lrt-3"
            prompt="You slide c to the right. What happens?"
            choices={[
              {
                text: "α falls and β rises",
                correct: true,
                feedback: "Less of the grey curve is past c (fewer false alarms), more of the teal curve is short of it (more misses).",
              },
              {
                text: "Both α and β fall",
                feedback: "Try it in Figure 3, step 4: the two areas move in opposite directions.",
              },
              {
                text: "α rises and β falls",
                feedback: "That is sliding c to the left.",
              },
            ]}
          />
        </>
      ),
    },
    {
      id: "np",
      gate: "lrt-4",
      title: "Which rule is best? Spend α where it buys the most",
      body: (
        <>
          <p>
            Figure 3 assumed the rule looks like "<M>{"\\bar x \\ge c"}</M>". Why that shape, and not, say, "reject when{" "}
            <M>{"\\bar x"}</M> is near 0.05", or a two-sided rule? Here is the idea behind the answer.
          </p>
          <p>
            Think of <M>{"\\alpha"}</M> as a <strong>budget</strong>. Putting a possible outcome <M>{"x"}</M> into the rejection
            region <em>costs</em> its probability under <M>{"H_0"}</M>, <M>{"L(\\theta_0;x)"}</M>, because that much false-alarm
            rate is used up. It <em>buys</em> its probability under <M>{"H_1"}</M>, <M>{"L(\\theta_1;x)"}</M>, as power. To buy
            the most power with a fixed budget, buy the best value for money first:
          </p>
          <Eq note="value for money of outcome x">{"\\Lambda(x) = \\frac{L(\\theta_1; x)}{L(\\theta_0; x)} = \\frac{\\text{power it buys}}{\\text{false alarm it costs}}"}</Eq>
          <Figure
            title="Figure 4 · Shopping with an α budget"
            caption="The x̄ axis is cut into slices. Bars show each slice's likelihood ratio; the highlighted slices are what a greedy shopper buys. Change the budget."
          >
            <BudgetFigure />
          </Figure>
          <Callout kind="theorem" title="Neyman–Pearson lemma">
            <p>
              To test <M>{"H_0: \\theta = \\theta_0"}</M> against <M>{"H_1: \\theta = \\theta_1"}</M>, reject <M>{"H_0"}</M> when
            </p>
            <Eq>{"\\frac{L(\\theta_1; x)}{L(\\theta_0; x)} > k, \\qquad\\text{with } k \\text{ chosen so that } P_{\\theta_0}\\!\\left(\\Lambda(X) > k\\right) = \\alpha."}</Eq>
            <p>No other test of size <M>{"\\alpha"}</M> has more power. This is the likelihood ratio test.</p>
          </Callout>
          <p>
            The lemma is Lemma 4.1 in <NotesLink page={4}>the notes, page 4</NotesLink>. Notice what it does <em>not</em> say
            yet: what the rejection region looks like in terms of the data. That is the next step.
          </p>
          <Checkpoint
            id="lrt-4"
            prompt="In the budget picture, why are the slices bought first always on the right?"
            choices={[
              {
                text: "Because Λ grows with x̄ here, so right-hand slices give the most power per unit of α",
                correct: true,
                feedback: "Right. Rank by Λ, and the ranking happens to be the same as ranking by x̄.",
              },
              {
                text: "Because H₀ puts little probability there, so they are cheap",
                feedback: "Cheap is not enough: a slice far left is also cheap under H₀ but buys almost no power. It is the ratio that counts.",
              },
              {
                text: "Because the lemma says to reject for large values",
                feedback: "The lemma only says 'large Λ'. That large Λ means large x̄ is something we derive.",
              },
            ]}
          />
        </>
      ),
    },
    {
      id: "derive",
      gate: "lrt-5",
      title: "From Λ > k to x̄ ≥ c",
      body: (
        <>
          <p>
            Now make the lemma concrete for our normal model (<NotesLink page={4}>notes, pages 4–5</NotesLink>). Start from the log
            likelihood of a sample <M>{"x_1, \\dots, x_n"}</M>:
          </p>
          <Eq>{"\\log L(\\mu; x) = -\\tfrac{n}{2}\\log(2\\pi\\sigma^2) - \\frac{1}{2\\sigma^2}\\sum_{i=1}^{n}(x_i-\\mu)^2."}</Eq>
          <p>
            <strong>Subtract the two hypotheses.</strong> The first term does not involve <M>{"\\mu"}</M>, so it cancels:
          </p>
          <Eq>{"\\log\\Lambda = -\\frac{1}{2\\sigma^2}\\Big[\\sum_i (x_i-\\mu_1)^2 - \\sum_i (x_i-\\mu_0)^2\\Big]."}</Eq>
          <p>
            <strong>Expand the squares.</strong> The <M>{"\\sum x_i^2"}</M> terms cancel too, and what is left depends on the data
            only through <M>{"\\bar x"}</M>:
          </p>
          <Eq note="linear in x̄, with slope n(μ₁−μ₀)/σ²">{"\\log\\Lambda = \\frac{n}{\\sigma^2}\\Big[(\\mu_1-\\mu_0)\\,\\bar x - \\tfrac12\\big(\\mu_1^2-\\mu_0^2\\big)\\Big]."}</Eq>
          <p>
            <strong>Read off the shape.</strong> Because <M>{"\\mu_1 > \\mu_0"}</M>, the slope is positive: <M>{"\\log\\Lambda"}</M>{" "}
            increases with <M>{"\\bar x"}</M>. An increasing function is above a level exactly when its input is past a point:
          </p>
          <Eq>{"\\Lambda(x) > k \\iff \\bar x \\ge c."}</Eq>
          <Figure title="Figure 5 · One cut, two descriptions" caption="Drag k. The horizontal cut on log Λ and the vertical cut on x̄ always describe the same samples.">
            <RatioFigure />
          </Figure>
          <p>
            <strong>Fix c using H₀ only.</strong> We never need to compute <M>{"k"}</M>. Under <M>{"H_0"}</M>,{" "}
            <M>{"\\bar X \\sim N(\\mu_0, \\sigma^2/n)"}</M>, so the size condition <M>{"P_{\\mu_0}(\\bar X \\ge c) = \\alpha"}</M> gives
          </p>
          <Eq>{"c = \\mu_0 + z_{1-\\alpha}\\,\\frac{\\sigma}{\\sqrt n}."}</Eq>
          <Callout kind="key">
            <p>
              <M>{"\\mu_1"}</M> appears in <M>{"\\Lambda"}</M> but not in <M>{"c"}</M>. It only decided the <em>direction</em> of the
              inequality. So the same test is most powerful against <em>every</em> <M>{"\\mu_1 > \\mu_0"}</M>, which is why the
              one-sided test of <NotesLink page={3}>section 2.1 in the notes</NotesLink> is the right one.
            </p>
          </Callout>
          <Checkpoint
            id="lrt-5"
            prompt="Which fact lets us replace Λ > k by x̄ ≥ c?"
            choices={[
              {
                text: "log Λ is an increasing function of x̄ (because μ₁ > μ₀)",
                correct: true,
                feedback: "Yes: monotone transformations preserve the ordering, so a cut on Λ is a cut on x̄.",
              },
              {
                text: "X̄ is normally distributed",
                feedback: "Normality is what lets us compute c afterwards; the shape of the region comes from monotonicity.",
              },
              {
                text: "k = c",
                feedback: "They live on different scales (k ≈ 3.14 here, c ≈ 0.1645). They describe the same cut.",
              },
            ]}
          />
        </>
      ),
    },
    {
      id: "example",
      gate: "lrt-6",
      title: "The worked example, end to end",
      body: (
        <>
          <p>Put the numbers in: <M>{"\\mu_0 = 0"}</M>, <M>{"\\sigma = 1"}</M>, <M>{"n = 100"}</M>, <M>{"\\alpha = 5\\%"}</M>, so <M>{"z_{0.95} = 1.645"}</M>.</p>
          <ol>
            <li>
              <strong>Threshold.</strong> <M>{"c = 0 + 1.645 \\times 1/\\sqrt{100} = 0.1645."}</M>
            </li>
            <li>
              <strong>Decision.</strong> <M>{"\\bar x = 0.21 \\ge 0.1645"}</M>, so <strong>reject</strong> <M>{"H_0"}</M>.
            </li>
            <li>
              <strong>Same thing on the Λ scale.</strong> <M>{"\\log\\Lambda = 100\\,[0.1\\times 0.21 - 0.005] = 1.6"}</M>, so{" "}
              <M>{"\\Lambda \\approx 4.95"}</M>; the threshold is <M>{"\\log k = 100\\,[0.1\\times 0.1645 - 0.005] = 1.145"}</M>, so{" "}
              <M>{"k \\approx 3.14"}</M>. The data are about five times as likely under <M>{"H_1"}</M>, past the bar of 3.14 that a 5%
              test demands.
            </li>
          </ol>
          <Callout kind="trap">
            <p>
              Computing <M>{"c"}</M> from <M>{"\\mu_1"}</M>, for example <M>{"c = \\mu_1 - 1.645\\,\\sigma/\\sqrt n"}</M>, breaks the
              size. The threshold comes from the null distribution only; <M>{"\\mu_1"}</M> affects the power, never <M>{"c"}</M>.
            </p>
          </Callout>
          <Checkpoint
            id="lrt-6"
            prompt="Same setup, but now n = 400 days. What is the 5% threshold c?"
            choices={[
              { text: "0.1645", feedback: "That is for n = 100. The standard error shrinks with √n." },
              {
                text: "0.0823",
                correct: true,
                feedback: "σ/√n = 1/20 = 0.05, so c = 1.645 × 0.05 ≈ 0.082. More data, a lower bar for the same α.",
              },
              { text: "0.0411", feedback: "That would need σ/√n = 0.025, i.e. n = 1,600. For n = 400, σ/√n = 0.05." },
            ]}
          />
        </>
      ),
    },
    {
      id: "power",
      gate: "lrt-7",
      title: "Power: what the test can actually see",
      body: (
        <>
          <p>
            We rejected <M>{"H_0"}</M> this time. But how often would this test catch a real 0.1% edge? That is its power:
          </p>
          <Eq>{"1-\\beta = P_{\\mu_1}(\\bar X \\ge 0.1645) = P\\!\\left(Z \\ge \\frac{0.1645 - 0.1}{0.1}\\right) = P(Z \\ge 0.645) \\approx 26\\%."}</Eq>
          <p>
            Only 26%. A genuine 0.1%-per-day strategy, about 25% a year, would be <strong>missed three times out of four</strong>{" "}
            with 100 days of data. Explore how that changes with more data:
          </p>
          <Figure
            title="Figure 6 · Power lab"
            caption="c is always set for α = 5%. Top: the two sampling distributions at your n. Bottom: power against n for your μ₁, with the 80% line."
          >
            <PowerLab />
          </Figure>
          <p>To reach the usual target of 80% power, solve for <M>{"n"}</M>:</p>
          <Eq>{"\\sqrt n = \\frac{(z_{0.95} + z_{0.80})\\,\\sigma}{\\mu_1 - \\mu_0} = \\frac{1.645 + 0.842}{0.1} \\approx 24.9 \\quad\\Longrightarrow\\quad n \\approx 619."}</Eq>
          <Callout kind="why">
            <p>
              About two and a half years of daily data to reliably detect a strong edge. Noise (<M>{"\\sigma = 1\\%"}</M>) dwarfs
              signal (<M>{"0.1\\%"}</M>), which is why short track records prove so little in either direction.
            </p>
          </Callout>
          <Checkpoint
            id="lrt-7"
            prompt="You want to detect a smaller edge, μ₁ = 0.05, with the same 80% power. Roughly how much data?"
            choices={[
              { text: "About twice as much (≈ 1,240 days)", feedback: "n scales with 1/(μ₁ − μ₀)², not 1/(μ₁ − μ₀)." },
              {
                text: "About four times as much (≈ 2,475 days)",
                correct: true,
                feedback: "Halving the edge doubles √n, so n quadruples: (2.487/0.05)² ≈ 2,474.",
              },
              { text: "The same, since c does not depend on μ₁", feedback: "c does not, but the power does: a smaller edge is harder to see." },
            ]}
          />
        </>
      ),
    },
    {
      id: "traps",
      gate: "lrt-8",
      title: "Three traps to avoid",
      body: (
        <>
          <Callout kind="trap" title="Trap 1 · Not rejecting is not accepting">
            <p>
              With 26% power, failing to reject says little. Report the power, or a confidence interval, before concluding
              "there is no edge".
            </p>
          </Callout>
          <Callout kind="trap" title="Trap 2 · The threshold comes from H₀">
            <p>
              <M>{"c"}</M> is pinned by <M>{"P_{\\mu_0}(\\bar X \\ge c) = \\alpha"}</M>. A bolder <M>{"\\mu_1"}</M> raises the power;
              it never moves <M>{"c"}</M>. Moving it anyway (say to 0.1355) quietly raises the false-alarm rate to about 8.8%.
            </p>
          </Callout>
          <Callout kind="trap" title="Trap 3 · α is per test, not per search">
            <p>Try enough strategies and some will pass by luck alone:</p>
            <DiscoveriesFigure />
          </Callout>
          <Checkpoint
            id="lrt-8"
            prompt={
              <>
                Same data model, but the worry is now that the stock <em>loses</em> money: <M>{"H_1: \\mu = -0.1"}</M>. What is the
                most powerful 5% test?
              </>
            }
            choices={[
              { text: "Reject when x̄ ≥ 0.1645", feedback: "That rule is built for alternatives above μ₀." },
              {
                text: "Reject when x̄ ≤ −0.1645",
                correct: true,
                feedback: "Now μ₁ − μ₀ < 0, so log Λ decreases in x̄ and the inequality flips; P₀(X̄ ≤ c) = 5% gives c = −0.1645.",
              },
              { text: "Reject when |x̄| ≥ 0.196", feedback: "That two-sided test has size 5% but is not most powerful against one specific side." },
            ]}
          />
        </>
      ),
    },
    {
      id: "practice",
      practice: ["lrt-p1", "lrt-p1-decision", "lrt-p2"],
      title: "Practice: a second strategy",
      body: (
        <>
          <p>
            Now try it on your own numbers. A different strategy is noisier, <M>{"\\sigma = 1.2\\%"}</M> a day (known), and has a
            longer record: <M>{"n = 400"}</M> days with an average of <M>{"\\bar x = 0.09\\%"}</M>. As before, test
          </p>
          <Eq>{"H_0:\\ \\mu = 0 \\qquad\\text{versus}\\qquad H_1:\\ \\mu = 0.1\\%\\text{ per day} \\qquad\\text{at } \\alpha = 5\\%."}</Eq>
          <PracticeProblem
            id="lrt-p1"
            label="Practice 1 · The threshold"
            prompt={
              <>
                What is the threshold <M>{"c"}</M> of the most powerful 5% test, "reject when <M>{"\\bar x \\ge c"}</M>"? Give it in
                percent, to three decimals.
              </>
            }
            unit="%"
            answer={0.0987}
            tolerance={0.0015}
            mistakes={[
              {
                value: 0.1176,
                feedback: "That uses z₀.₉₇₅ = 1.96, the two-sided cut-off. H₁ lies on one side only, so the test is one-sided: use z₀.₉₅ = 1.645.",
              },
              {
                value: 0.0822,
                feedback: "That uses σ = 1%, from the lesson's example. This strategy has σ = 1.2%.",
              },
              {
                value: 0.1645,
                feedback: "That is the lesson's threshold, for σ = 1% and n = 100. Recompute σ/√n for this strategy.",
              },
              {
                value: 0.0013,
                feedback: "It looks like you started from μ₁ (0.1 − 0.0987). The threshold comes from H₀ alone: c = μ₀ + z₀.₉₅·σ/√n.",
              },
              {
                value: 0.0049,
                feedback: "You divided σ by n instead of √n. The standard error of x̄ is σ/√n = 1.2/20.",
              },
              {
                value: 1.974,
                feedback: "That is z₀.₉₅·σ, the spread of a single day. The test is on the average, whose spread is σ/√n.",
              },
            ]}
            hint={
              <>
                Under <M>{"H_0"}</M>, <M>{"\\bar X \\sim N(0, \\sigma^2/n)"}</M>. Find <M>{"c"}</M> with{" "}
                <M>{"P_0(\\bar X \\ge c) = 5\\%"}</M>, as in section 5.
              </>
            }
            rightFeedback={
              <>
                <M>{"c = 1.645 \\times 1.2/\\sqrt{400} \\approx 0.0987\\%"}</M>. A longer record lowers the bar, a noisier strategy
                raises it.
              </>
            }
            solution={
              <ol>
                <li>
                  Standard error: <M>{"\\sigma/\\sqrt n = 1.2/\\sqrt{400} = 0.06"}</M>.
                </li>
                <li>
                  Size condition under <M>{"H_0"}</M>: <M>{"P_0(\\bar X \\ge c) = 0.05 \\Rightarrow c = 0 + z_{0.95} \\times 0.06"}</M>.
                </li>
                <li>
                  <M>{"c = 1.645 \\times 0.06 \\approx 0.0987\\%"}</M>. <M>{"\\mu_1"}</M> plays no part (
                  <NotesLink page={5}>notes, page 5</NotesLink>).
                </li>
              </ol>
            }
          />
          <Checkpoint
            id="lrt-p1-decision"
            prompt={
              <>
                With <M>{"\\bar x = 0.09\\%"}</M> and your threshold, what does the test say?
              </>
            }
            choices={[
              {
                text: "Reject H₀: the edge is real",
                feedback: "0.09 is below c ≈ 0.0987, so the data do not land in the rejection region.",
              },
              {
                text: "Do not reject H₀",
                correct: true,
                feedback: "0.09 < 0.0987. But remember Trap 1: that is not evidence that μ = 0. Practice 2 shows why.",
              },
              {
                text: "Accept H₀: the strategy has no edge",
                feedback: "A test never accepts H₀. It can only fail to find enough evidence against it.",
              },
            ]}
          />
          <PracticeProblem
            id="lrt-p2"
            label="Practice 2 · The power"
            prompt={
              <>
                Suppose the strategy really does earn <M>{"\\mu = 0.1\\%"}</M> per day. How likely is this test to reject{" "}
                <M>{"H_0"}</M>, that is, what is its power? Give it in percent.
              </>
            }
            unit="%"
            answer={50.9}
            tolerance={1.5}
            mistakes={[
              {
                value: 49.1,
                feedback: "That is β, the chance of missing the edge. Power is 1 − β.",
              },
              {
                value: 5,
                feedback: "That is α, the false-alarm rate when μ = 0. Power is computed in the world where μ = 0.1% per day.",
              },
              {
                value: 38.5,
                feedback: "That uses the two-sided threshold 0.1176. With the one-sided c ≈ 0.0987 the power is higher.",
              },
              {
                value: 26,
                feedback: "That is the power in the lesson's example. Here σ/√n = 0.06 and c ≈ 0.0987.",
              },
              {
                value: 0.51,
                feedback: "Right idea, wrong units: give the power in percent (0.51 is 51%).",
              },
            ]}
            hint={
              <>
                Under <M>{"H_1"}</M> (<M>{"\\mu = 0.1\\%"}</M> per day), <M>{"\\bar X \\sim N(0.1, 0.06^2)"}</M> in percent per day. Standardise <M>{"P_{0.1}(\\bar X \\ge c)"}</M>, as in
                section 7.
              </>
            }
            rightFeedback={
              <>
                About 51%: a coin flip. The true mean, 0.1% per day, sits almost exactly on the threshold, so half the time <M>{"\\bar x"}</M>{" "}
                lands below it. Failing to reject here says very little.
              </>
            }
            solution={
              <ol>
                <li>
                  <M>{"1 - \\beta = P_{0.1}(\\bar X \\ge 0.0987) = P\\!\\left(Z \\ge \\frac{0.0987 - 0.1}{0.06}\\right) = P(Z \\ge -0.02)"}</M>.
                </li>
                <li>
                  <M>{"P(Z \\ge -0.02) = \\Phi(0.02) \\approx 0.509"}</M>, so the power is about <strong>51%</strong>.
                </li>
                <li>
                  For 80% power you would need <M>{"n = \\big((1.645 + 0.842)\\times 1.2 / 0.1\\big)^2 \\approx 891"}</M> days.
                </li>
              </ol>
            }
          />
        </>
      ),
    },
    {
      id: "ask",
      title: "Ask the tutor about the notes",
      body: (
        <>
          <p>
            The chat panel beside this lesson is a tutor that answers with Lecture 8's notes in hand. When a step in the notes
            does not click, ask about that step in your own words. Here is a question a student might ask after reading the
            example on <NotesLink page={4}>pages 4–5</NotesLink>:
          </p>
          <AskTutor
            question={TUTOR_QUESTION}
            where={
              <>
                <strong>Where the notes answer it:</strong> the example after Lemma 4.1 (
                <NotesLink page={5}>notes, page 5</NotesLink>). <M>{"\\mu_1"}</M> only fixes the direction of the inequality; then{" "}
                <M>{"c"}</M> is chosen from <M>{"P_{\\mu_0}(\\bar X \\ge c) = \\alpha"}</M>, which involves <M>{"H_0"}</M> alone. Check
                the tutor's answer against that page, and against section 5 of this lesson.
              </>
            }
          />
        </>
      ),
    },
    {
      id: "next",
      title: "Where this goes next",
      body: (
        <>
          <p>We assumed <M>{"\\sigma"}</M> was known. In practice it is not, and <M>{"H_0: \\mu = \\mu_0"}</M> then leaves{" "}
            <M>{"\\sigma"}</M> free. Lecture 9 handles this with the <strong>generalized</strong> likelihood ratio: maximize the
            likelihood inside <M>{"H_0"}</M> and overall, and compare.
          </p>
          <Eq>{"\\lambda(x) = \\frac{\\sup_{\\theta\\in\\Theta_0} L(\\theta; x)}{\\sup_{\\theta\\in\\Theta} L(\\theta; x)} \\le 1."}</Eq>
          <p>
            The same move as section 5, "simplify, then use monotonicity", turns <M>{"\\lambda(x) \\le k"}</M> into the
            two-sided <M>{"t"}</M>-test <M>{"|\\bar x - \\mu_0| / (s/\\sqrt n) \\ge c"}</M>, whose threshold comes from the{" "}
            <M>{"t_{n-1}"}</M> distribution. That distribution is in Lecture 8's own Figure 1:
          </p>
          <Figure
            title="From the lecture notes · Lecture 8, Figure 1"
            caption={
              <>
                Student's <M>{"t"}</M> densities with 5, 20 and 40 degrees of freedom (<NotesLink page={2}>notes, page 2</NotesLink>).
                Fewer degrees of freedom means heavier tails, so the threshold <M>{"c"}</M> moves out.
              </>
            }
          >
            <img src={figure1} alt="Student's t probability density functions with 5, 20 and 40 degrees of freedom" />
          </Figure>
          <p>
            And when no exact distribution is available, a Taylor expansion around the MLE shows{" "}
            <M>{"-2\\log\\lambda \\to \\chi^2_1"}</M>, so the recipe still works for large samples.
          </p>
          <Callout kind="key" title="Before moving on, you should be able to">
            <ul>
              <li>State the two errors, and why <M>{"\\alpha"}</M> is fixed first.</li>
              <li>Explain the Neyman–Pearson lemma as "spend <M>{"\\alpha"}</M> where <M>{"\\Lambda"}</M> is largest".</li>
              <li>Reduce <M>{"\\Lambda > k"}</M> to a rule on a statistic by monotonicity, and set its threshold from <M>{"H_0"}</M> alone.</li>
              <li>Compute power, and the sample size needed for a target power.</li>
            </ul>
          </Callout>
        </>
      ),
    },
  ];

  return (
    <LessonShell
      storageKey="lesson.v1.ieor4709.8"
      kicker="IEOR 4709 · Lecture 8 · Lesson"
      title="The likelihood ratio test"
      intro={
        <p>
          How do you decide whether a trading edge is real? This lesson builds the best possible test for that question from
          scratch, with one worked example, interactive figures, two practice problems and an example question for the tutor. Each section ends with a quick check: answer it correctly to open the next one. You can try as often as you need.
        </p>
      }
      sections={sections}
      onOpenNotes={onOpenNotes}
      onAskTutor={onAskTutor}
      onSectionChange={onSectionChange}
      unlockAll={unlockAll}
    />
  );
}
