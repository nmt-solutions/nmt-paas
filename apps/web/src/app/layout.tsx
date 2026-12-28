import { consoleSessionState } from "@/services/console-session";
import { SessionRetry } from "@/components/auth/signin";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui/spinner";
import "@fontsource-variable/manrope";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./globals.css";
import { ThemeProvider } from "next-themes";
import { TooltipProvider } from "@/components/ui/tooltip";
import AppSidebarProvider from "@/providers/app-sidebar-provider";
import { TRPCReactProvider } from "@/trpc/client";
import { Toaster } from "@/components/ui/sonner";
import activation from "@/config/activation.json";

export const metadata: Metadata = {
  title: "NMT Deploy",
  description: "Deploy projects from GitHub and follow their builds and logs.",
  icons: { icon: "/assets/nmt-logo.svg" },
};

async function ConsoleSession({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = await consoleSessionState();
  if (session === "unavailable") return <SessionRetry />;
  const user = session?.user;
  const profile = user
    ? {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        profilePictureUrl: user.profilePictureUrl,
        permissions: session.permissions,
      }
    : null;
  return <AppSidebarProvider profile={profile}>{children}</AppSidebarProvider>;
}

function OpeningConsole() {
  return (
    <div
      role="status"
      className="flex min-h-screen items-center justify-center gap-3 font-heading text-lg font-semibold"
    >
      <Spinner className="size-5 text-primary" /> Opening NMT Deploy…
    </div>
  );
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col">
        <TRPCReactProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="system"
            enableSystem
            disableTransitionOnChange
          >
            <TooltipProvider>
              {activation.workos ? (
                <Suspense fallback={<OpeningConsole />}>
                  <ConsoleSession>{children}</ConsoleSession>
                </Suspense>
              ) : (
                children
              )}
            </TooltipProvider>
            <Toaster />
          </ThemeProvider>
        </TRPCReactProvider>
      </body>
    </html>
  );
}
