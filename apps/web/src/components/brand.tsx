import Image from "next/image";
import Link from "next/link";
import { LinkFeedback } from "./link-feedback";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-2.5 rounded-lg font-brand sm:gap-3"
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-white">
        <LinkFeedback
          label={href === "/" ? "Opening home" : "Opening dashboard"}
        >
          <Image
            src="/assets/nmt-logo.svg"
            alt=""
            width={28}
            height={28}
            unoptimized
          />
        </LinkFeedback>
      </span>
      <span className="flex flex-col gap-0.5 text-base leading-tight font-semibold tracking-tight sm:text-lg">
        NMT Deploy
        <span className="text-[0.65rem] font-medium tracking-normal text-muted-foreground">
          by NMT Solutions
        </span>
      </span>
    </Link>
  );
}
