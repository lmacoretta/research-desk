import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Research Desk",
  description: "Análisis de acciones con agentes.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // Tema único oscuro (add-lab-sphere, Decisión 2): la clase `dark` activa
    // los tokens y las variantes `dark:`; `colorScheme` hace que los
    // controles nativos (scrollbars, autocompletado) también sean oscuros.
    <html
      lang="es"
      className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      style={{ colorScheme: "dark" }}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
