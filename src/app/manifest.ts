import type { MetadataRoute } from "next";

/** Installable app manifest (Android / desktop). iPhone uses the Apple metadata in the root layout. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Nexai Revenue Recovery",
    short_name: "Nexai NRR",
    description: "Nexai Digital's revenue recovery dashboard.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#14263D",
    theme_color: "#14263D",
    categories: ["business", "productivity"],
    lang: "en-GB",
    dir: "ltr",
    prefer_related_applications: false,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
