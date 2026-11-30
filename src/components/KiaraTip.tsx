import { useState } from "react";
import kiaraAsset from "@/assets/kiara.asset.json";
import { useSiteContent } from "@/hooks/use-site-content";

export function KiaraTip({ tip }: { tip: string }) {
  const { content } = useSiteContent();
  const [imgFailed, setImgFailed] = useState(false);
  const fallbackAsset = kiaraAsset.url.startsWith("/__l5e/") ? "" : kiaraAsset.url;
  const kiaraImg =
    content?.kiara_image_url?.trim() ||
    content?.about_kiara_image_url?.trim() ||
    fallbackAsset;

  return (
    <div className="flex items-start gap-3 rounded-2xl border border-border bg-card p-3">
      {kiaraImg && !imgFailed ? (
        <img
          src={kiaraImg}
          alt="Kiara"
          width={40}
          height={40}
          onError={() => setImgFailed(true)}
          className="h-10 w-10 shrink-0 rounded-full object-cover ring-2 ring-[var(--brand-orange)]"
        />
      ) : (
        <div
          aria-hidden="true"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--brand-orange)_18%,white)] text-base ring-2 ring-[var(--brand-orange)]"
        >
          🐾
        </div>
      )}
      <div
        className="relative flex-1 rounded-xl px-3 py-2 text-sm"
        style={{
          background: "color-mix(in oklab, var(--brand-orange) 10%, white)",
        }}
      >
        <p className="text-xs font-bold uppercase tracking-wider text-[var(--brand-orange)]">
          Consejo de Kiara 🐾
        </p>
        <p className="mt-1 text-foreground">{tip}</p>
      </div>
    </div>
  );
}
