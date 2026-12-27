import type { ReactNode } from "react";
import { AgentFace, PersonFace } from "@/components/ui/agent-face";
import { modelsForProvider } from "@/features/providers/model-choices";
import { FaceRow } from "@/features/system/face-row";
import type { ProviderTestState } from "../step-logic";
import type { OnboardingDraft, OnboardingStepId } from "../types";

/** The face that says each step: 76 px on a phone, `size` beside the form. */
function Speaker({ awake = true, size = 188 }: { awake?: boolean; size?: number }) {
  return (
    <div aria-hidden="true" style={{ "--face": `${size}px` } as React.CSSProperties} className="shrink-0 [&_svg]:size-19 md:[&_svg]:size-(--face)">
      <AgentFace name="Agent" index={0} state={awake ? "waiting" : "idle"} />
    </div>
  );
}

function Bubble({ children }: { children: ReactNode }) {
  return (
    <div className="max-w-82 rounded-bubble rounded-bl-lg bg-card px-4 py-3 text-left text-sub shadow-card md:px-6 md:py-4.5 md:text-[20px] md:leading-7">
      {children}
    </div>
  );
}

/** The left side of onboarding: the team reacts to what you fill in. */
export function OnboardingStage({ step, draft, providerTest }: { step: OnboardingStepId; draft: OnboardingDraft; providerTest: ProviderTestState }) {
  const role = draft.roles[0];
  const folder = draft.workspaceRoot.split("/").filter(Boolean).pop() ?? "your folder";
  const connected = providerTest.status === "success";
  const models = connected ? providerTest.models : undefined;
  const model = modelsForProvider(role?.llm ?? "", models).find((item) => item.id === role?.model)?.name ?? role?.model;

  return (
    <div className="flex flex-1 items-center gap-3 md:min-h-90 md:flex-col md:justify-center md:gap-6 md:py-6 md:text-center [&>*]:max-md:order-2">
      {step === "owner" ? (
        <>
          <Bubble>
            <strong>Hello.</strong> We are the kind of team that works while you do something else.
          </Bubble>
          <div className="max-md:!order-1 md:hidden">
            <Speaker />
          </div>
          <div aria-hidden="true" className="grid grid-cols-2 gap-3.5 max-md:hidden">
            {[0, 1, 2, 3].map((index) => (
              <AgentFace key={index} name="Agent" index={index} state="waiting" size={104} />
            ))}
          </div>
        </>
      ) : null}

      {step === "organization" ? (
        <>
          <div className="max-md:hidden">
            <div aria-hidden="true" className="h-8.5 w-32 rounded-t-field bg-accent/25" />
            <div className="flex min-w-75 flex-col items-center gap-4 rounded-panel rounded-tl-none bg-card p-6 shadow-card">
              <FaceRow size={52} />
              <p className="max-w-64 font-mono text-sub break-all">{draft.workspaceRoot || "your project folder"}</p>
            </div>
          </div>
          <div className="max-md:!order-1 md:hidden">
            <Speaker awake={false} />
          </div>
          <p className="max-w-75 text-sub md:text-lg">Agents stay inside this folder. They cannot read or write outside it.</p>
        </>
      ) : null}

      {step === "provider" ? (
        <>
          <Bubble>
            {connected ? (
              <>
                <strong>Good morning!</strong> I can think now.
                {models?.length ? ` ${models.length} ${models.length === 1 ? "model is" : "models are"} ready.` : null}
              </>
            ) : (
              <span className="font-extrabold">zzz</span>
            )}
          </Bubble>
          <div className="max-md:!order-1">
            <Speaker awake={connected} />
          </div>
          {connected ? null : <p className="max-w-75 text-sub max-md:hidden md:text-lg">Your first agent wakes up when a model provider answers.</p>}
        </>
      ) : null}

      {step === "agent" && role ? (
        <>
          <Bubble>
            <strong>Hi, I’m {role.agentName === role.title ? "" : `${role.agentName || "new here"}, `}your {role.title}.</strong> I stay in {folder} and I ask you before I run a command.
          </Bubble>
          <div className="max-md:!order-1">
            <Speaker />
          </div>
          <p className="max-md:hidden">
            <strong className="block text-[20px] break-all">{role.agentName}</strong>
            <span className="text-mute">
              {role.title}
              {model ? `, on ${model}` : null}
            </span>
          </p>
        </>
      ) : null}

      {step === "review" ? (
        <>
          <Bubble>One look, and we start. Ask me to read the project, and I tell you what I would improve.</Bubble>
          <div className="flex items-end gap-4 max-md:!order-1">
            <Speaker size={150} />
            <div className="rounded-full bg-card [&>span]:bg-card max-md:hidden">
              <PersonFace name={draft.ownerName || "You"} size={72} />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
