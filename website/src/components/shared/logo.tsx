import Image from "next/image";
import { siteConfig } from "~/lib/site-info";

export function Logo({
  width = 32,
  height = 32,
  className,
}: {
  width?: number;
  height?: number;
  className?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Image
        src="/icon.png"
        alt={`${siteConfig.name} logo`}
        width={width}
        height={height}
        className={className}
      />
      <span className="font-bold text-xl tracking-tight hidden sm:inline-block">
        {siteConfig.name}
      </span>
    </div>
  );
}
