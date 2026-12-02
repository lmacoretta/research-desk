import { MarketDataDesk } from "./_components/market-data/market-data-desk";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:py-16">
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-xl font-semibold tracking-tight">Research Desk</h1>
        <p className="text-sm text-muted-foreground">
          Preguntá por el precio, los históricos o las métricas de una acción.
        </p>
      </header>
      <MarketDataDesk />
    </main>
  );
}
