import { consoleSession } from "@/services/console-session";
import Link from "next/link";
import { LinkFeedback } from "@/components/link-feedback";
import {
  ArrowDown,
  ArrowUpRight,
  GitBranch,
  Layers,
  Terminal,
} from "lucide-react";
import { Brand } from "@/components/brand";
import SignIn, { SwitchAccount } from "@/components/auth/signin";
import { ToggleTheme } from "@/components/theme/toggle-theme";
import { Button } from "@/components/ui/button";
import activation from "@/config/activation.json";
import { privateImports } from "@/config/deployment-mode";
import { DeploymentExample } from "./deployment-example";

const steps = [
  {
    icon: GitBranch,
    title: "Choose a repository",
    detail: "Connect GitHub and select the branch you want to deploy.",
  },
  {
    icon: Layers,
    title: "Review the build",
    detail:
      "Check the detected framework and adjust the build command if needed.",
  },
  {
    icon: Terminal,
    title: "Follow the deployment",
    detail: "See which commit ran and read the logs as your app starts.",
  },
];

export default async function Home() {
  const isLoggedIn = activation.workos && Boolean(await consoleSession());

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:z-50 focus:bg-card focus:p-4"
      >
        Skip to content
      </a>
      <header className="glass-chrome sticky top-3 z-20 mx-auto mt-3 flex min-h-18 w-[calc(100%-24px)] max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:top-4 sm:mt-4 sm:w-[calc(100%-48px)] sm:px-5">
        <Brand />
        <nav
          aria-label="Main navigation"
          className="flex items-center gap-2 sm:gap-5"
        >
          <a
            href="#example"
            className="hidden font-heading text-sm text-muted-foreground hover:text-foreground md:block"
          >
            Example
          </a>
          <a
            href="#how-it-works"
            className="hidden font-heading text-sm text-muted-foreground hover:text-foreground md:block"
          >
            How it works
          </a>
          <ToggleTheme />
          {isLoggedIn ? (
            <Button asChild className="max-sm:h-10 max-sm:px-3 max-sm:text-xs">
              <Link href="/dashboard">
                Open console{" "}
                <LinkFeedback label="Opening console">
                  <ArrowUpRight className="hidden sm:block" />
                </LinkFeedback>
              </Link>
            </Button>
          ) : activation.workos ? (
            <SignIn />
          ) : (
            <Button asChild className="hidden sm:inline-flex">
              <a href="https://www.nmtsolutions.in/">
                NMT Solutions <ArrowUpRight />
              </a>
            </Button>
          )}
        </nav>
      </header>
      <main
        id="main-content"
        className="mx-auto w-full max-w-6xl flex-1 px-5 sm:px-10 lg:px-12"
      >
        <section className="grid items-center gap-10 py-14 sm:py-20 lg:grid-cols-[1.05fr_1fr] lg:gap-14 lg:py-24">
          <div className="flex flex-col items-start gap-6 sm:gap-7">
            <p className="flex items-center gap-2 text-xs font-semibold text-primary">
              <GitBranch className="size-4" /> Application hosting
            </p>
            <h1 className="font-brand text-[clamp(2.75rem,5.2vw,4.8rem)] leading-[1.04] font-[550] tracking-[-0.055em]">
              From GitHub
              <br />
              <span className="brand-text">to production.</span>
            </h1>
            <p className="max-w-md text-base leading-8 text-balance text-muted-foreground">
              {activation.workos &&
              !activation.publicWorkloads &&
              !privateImports
                ? "Sign in to create a project and explore plans. App deployments are paused."
                : "Deploy your app, follow the build and check its logs in one place."}
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <Button size="lg" asChild>
                {isLoggedIn ? (
                  <Link href="/projects">
                    View projects{" "}
                    <LinkFeedback label="Opening projects">
                      <ArrowUpRight />
                    </LinkFeedback>
                  </Link>
                ) : (
                  <a href="#how-it-works">
                    How it works <ArrowDown />
                  </a>
                )}
              </Button>
              {isLoggedIn && <SwitchAccount />}
              {!activation.workos && <SignIn />}
            </div>
          </div>
          <DeploymentExample />
        </section>
        <section
          id="how-it-works"
          className="scroll-mt-28 border-t py-10 sm:py-14"
        >
          <h2 className="text-3xl font-semibold">How it works</h2>
          <ol className="mt-7 grid gap-7 md:grid-cols-3 md:gap-10">
            {steps.map(({ icon: Icon, title, detail }) => (
              <li key={title}>
                <h3 className="flex items-center gap-2.5 text-lg font-semibold">
                  <Icon className="size-5 text-primary" /> {title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  {detail}
                </p>
              </li>
            ))}
          </ol>
        </section>
      </main>
      <footer className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-6 text-xs text-muted-foreground sm:px-10 lg:px-12">
        <span>NMT Deploy</span>
        <a
          href="https://www.nmtsolutions.in/"
          className="flex items-center gap-1 hover:text-foreground"
        >
          NMT Solutions <ArrowUpRight className="size-3.5" />
        </a>
      </footer>
    </>
  );
}
