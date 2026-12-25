import { ONBOARDING_STEPS, type OnboardingStepId } from "../types";

/** One dot per step. A dot opens its step once the steps before it are complete. */
export function StepDots({
  activeStep,
  isStepAccessible,
  onStepClick,
}: {
  activeStep: OnboardingStepId;
  isStepAccessible: (stepId: OnboardingStepId) => boolean;
  onStepClick: (stepId: OnboardingStepId) => void;
}) {
  const activeIndex = ONBOARDING_STEPS.findIndex((step) => step.id === activeStep);
  return (
    <nav aria-label="Onboarding progress">
      <ol className="flex items-center">
        {ONBOARDING_STEPS.map((step, index) => {
          const active = index === activeIndex;
          return (
            <li key={step.id} className="flex">
              <button
                type="button"
                title={step.title}
                aria-label={`Step ${index + 1} of ${ONBOARDING_STEPS.length}: ${step.title}`}
                aria-current={active ? "step" : undefined}
                disabled={!isStepAccessible(step.id)}
                onClick={() => onStepClick(step.id)}
                className="group rounded-full px-0.75 py-2 disabled:cursor-default"
              >
                <span
                  className={`block h-2.5 rounded-full md:h-3 ${active ? "w-6.5 md:w-8.5" : "w-2.5 md:w-3"} ${
                    index <= activeIndex ? "bg-accent" : "bg-fill-strong"
                  }`}
                />
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
