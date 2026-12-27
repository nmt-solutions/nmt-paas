import { consoleSession } from "@/services/console-session";
import type { Metadata } from "next";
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

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const session = activation.workos ? await consoleSession() : null;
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
                <AppSidebarProvider profile={profile}>
                  {children}
                </AppSidebarProvider>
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
