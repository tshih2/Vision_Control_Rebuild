import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "VisionControl.AI — Live pose → controlled image generation",
  description:
    "Capture your body pose with your webcam and generate a pose-controlled AI image in the browser.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="bg-console min-h-screen text-neutral-100 antialiased">
        {children}
      </body>
    </html>
  );
}
