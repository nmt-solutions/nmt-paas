import type { ReactNode } from "react";
import { SwitchAccount } from "@/components/auth/signin";
import { consoleSession } from "@/services/console-session";
import { privateMode, privateOperator } from "@/services/private-host";
import { PrivateApps } from "./private-apps";

export default async function DashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  const operator = await privateOperator();
  const otherAccount =
    privateMode() && !operator ? await consoleSession() : null;
  return (
    <>
      {operator && <PrivateApps key={operator} />}
      {otherAccount && (
        <div className="glass-panel flex flex-wrap items-center justify-between gap-3 p-5">
          <p className="text-sm wrap-anywhere text-muted-foreground">
            Preview deployments aren’t available for {otherAccount.user.email}.
          </p>
          <SwitchAccount />
        </div>
      )}
      {children}
    </>
  );
}
