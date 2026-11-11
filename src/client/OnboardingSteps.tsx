import { Check } from "lucide-react";

const steps = ["Log in", "Set up organization", "Connect repository"];

export function OnboardingSteps({ current }: { current: 1 | 2 | 3 }) {
  return <ol className="onboarding-steps" aria-label="Account setup progress">
    {steps.map((label, index) => <li key={label} className={index + 1 < current ? "complete" : ""} aria-current={index + 1 === current ? "step" : undefined}>
      <span className="onboarding-step-number" aria-hidden="true">{index + 1 < current ? <Check size={12} /> : index + 1}</span>
      <span>{label}</span>
      {index + 1 < current && <span className="sr-only"> completed</span>}
    </li>)}
  </ol>;
}
