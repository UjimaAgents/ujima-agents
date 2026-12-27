import { hero } from "./content";
import { HeroHeadline } from "./hero-headline";
import { GitHubButton, LandingContainer, PrimaryButton } from "./primitives";
import { DemoVideo } from "./demo-video";

export function HeroSection() {
  return (
    <section className="landing-hero-bg relative isolate min-h-[92vh]">
      <LandingContainer
        wide
        className="relative z-10 flex min-h-[92vh] flex-col items-center justify-start px-4 pb-20 text-center"
        style={{ paddingTop: "170px" }}
      >
        <div className="mx-auto w-full max-w-4xl">
          <HeroHeadline />
          <p className="landing-hero-enter landing-hero-delay-2 mx-auto mt-6 max-w-lg text-[17px] leading-relaxed text-zinc-600 dark:text-zinc-400 md:text-[19px]">
            {hero.body}
          </p>
          <div className="landing-hero-enter landing-hero-delay-3 mt-10 flex flex-wrap justify-center gap-3">
            <PrimaryButton href="/onboarding">{hero.primaryCta}</PrimaryButton>
            <GitHubButton>View on GitHub</GitHubButton>
          </div>
          <DemoVideo />
        </div>
      </LandingContainer>
    </section>
  );
}
