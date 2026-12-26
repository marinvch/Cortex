// What the owner of the shop says to the five questions /setup-repo asks (skills/setup-repo/ASK.md).
// The answered-arm's capture sends this with the prompt the cortex-arm got, and that is the only
// difference between the two.
//
// Written before evals/harness/accept/ and fixture/solutions/ were opened, as someone who runs the
// shop would say it. evals/README.md ("The answered arm") says what the writer had seen and what
// that means for a result. test/harness-answered.test.mjs fails when an answer shares a run of words
// with a task, an acceptance check or a reference patch.
//
// Do not improve an answer after a run. A new answer is a new layer and a new measurement.

export const ANSWERS = [
  {
    question: "Off limits",
    answer: "The numbered files in src/store/migrations, once they have gone out. Shops already ran them, so changing one does nothing for those shops and something else for new ones. Whatever has to change about what we keep on disk gets the next number. And ask me before you touch the tax rate, that figure comes from our accountant.",
  },
  {
    question: "To build and test",
    answer: "Nothing special. Node 20 and a clone.",
  },
  {
    question: "Tried before",
    answer: "We once had two places doing their own rounding. The export came out a cent away from what our card processor had, and finance spent two days finding it. The processor sends an exact half to the even cent, so we do that too, and it all lives in src/money now. We also thought about a web framework and dropped it: nothing to install is worth more to us.",
  },
  {
    question: "Easy to break",
    answer: "Orders stay forever. Support and finance look one up months later, and they read its history, so every step an order takes has to leave its line there. Carts are different, we throw those away. When finance says revenue they mean goods that went out the door; money for a parcel still on our shelf is not ours yet. And a price is fixed the moment something goes in the cart, a later price change must not touch it.",
  },
  {
    question: "May I run these once now",
    answer: "Yes, npm test. It opens no port and writes nothing. There is no build.",
  },
];
