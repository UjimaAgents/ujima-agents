import { PersonFace } from "@/components/ui/agent-face";
import { Chip, Group, Row } from "@/components/ui/parts";
import { redirect } from "next/navigation";
import { LogoutButton } from "@/components/logout-button";
import { chatStorageKey } from "@/features/workspace/conversation-routing";
import { SettingsLayout } from "@/features/settings/shared/settings-layout";
import { DaemonUnavailablePanel } from "@/features/system/daemon-unavailable-panel";
import { roleTitle } from "@/features/team/role-title";
import { getServerBootstrap } from "@/server/ujima-daemon";
import { ThemeChoice } from "./theme-choice";

export default async function ProfilePage() {
  const bootstrap = await getServerBootstrap().catch(() => null);
  if (!bootstrap) {
    return <DaemonUnavailablePanel />;
  }

  if (bootstrap.onboardingStatus === "pending") {
    redirect("/onboarding");
  }
  if (!bootstrap.auth.authenticated || !bootstrap.auth.user || !bootstrap.auth.member) {
    redirect("/login");
  }

  const { user, member, session } = bootstrap.auth;
  const organizationName = bootstrap.organization?.name ?? "Unavailable";
  const rows = [
    ["Organization", organizationName],
    ["Project folder", bootstrap.team?.workspaceRoot ?? "Unavailable"],
    ["Joined", user.createdAt ? formatDate(user.createdAt) : "Unknown"],
    ["Last seen", session?.lastSeenAt ? formatDate(session.lastSeenAt, "short") : "Unavailable"],
  ];

  return (
    <SettingsLayout chatKey={chatStorageKey(bootstrap)} page="profile" workspaceName={organizationName} personName={member.name}>
      <div className="flex w-full max-w-180 flex-col gap-5.5">
        <div className="flex flex-wrap items-center gap-5.5 rounded-panel bg-fill px-7 py-6.5 max-md:px-5">
          <PersonFace name={member.name} size={96} />
          <div className="min-w-0 flex-[1_1_240px]">
            <h2 className="truncate text-title">{member.name}</h2>
            <p className="truncate text-mute">{user.email}</p>
            <p className="mt-2 [&>span]:bg-card">
              <Chip>{roleTitle(member.roleName, [])}</Chip>
            </p>
          </div>
          <LogoutButton />
        </div>

        <Group>
          {rows.map(([label, value]) => (
            <Row
              key={label}
              className="px-5"
              leading={<span className="w-37.5 text-mute">{label}</span>}
              primary={<span className={label === "Project folder" ? "font-mono text-label break-all" : ""}>{value}</span>}
            />
          ))}
        </Group>

        <ThemeChoice />
      </div>
    </SettingsLayout>
  );
}

function formatDate(value: string, timeStyle?: "short") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle }).format(date);
}
