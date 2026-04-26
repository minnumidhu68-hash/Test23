export default function App() {
  return (
    <div
      style={{
        minHeight: "100vh",
        background: "linear-gradient(135deg, #0f172a 0%, #1e3a5f 50%, #0f172a 100%)",
        color: "#f8fafc",
        fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
      }}
    >
      {/* Hero */}
      <div style={{ textAlign: "center", maxWidth: 640, width: "100%" }}>
        <div style={{ fontSize: 72, marginBottom: 8 }}>⚽</div>
        <h1
          style={{
            fontSize: "clamp(2rem, 6vw, 3.5rem)",
            fontWeight: 800,
            margin: "0 0 12px",
            background: "linear-gradient(90deg, #38bdf8, #818cf8)",
            WebkitBackgroundClip: "text",
            WebkitTextFillColor: "transparent",
          }}
        >
          FootyOracle
        </h1>
        <p
          style={{
            fontSize: "clamp(1rem, 2.5vw, 1.25rem)",
            color: "#94a3b8",
            margin: "0 0 40px",
            lineHeight: 1.6,
          }}
        >
          AI-powered football predictions for the world's top leagues — delivered
          daily on Telegram.
        </p>

        <a
          href="https://t.me/Edgeprediction_bot"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            background: "linear-gradient(90deg, #38bdf8, #818cf8)",
            color: "#0f172a",
            fontWeight: 700,
            fontSize: "1.1rem",
            padding: "14px 32px",
            borderRadius: 50,
            textDecoration: "none",
            boxShadow: "0 8px 32px rgba(56,189,248,0.3)",
            transition: "transform 0.15s, box-shadow 0.15s",
          }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLAnchorElement).style.transform = "scale(1.04)";
            (e.currentTarget as HTMLAnchorElement).style.boxShadow =
              "0 12px 40px rgba(56,189,248,0.45)";
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLAnchorElement).style.transform = "scale(1)";
            (e.currentTarget as HTMLAnchorElement).style.boxShadow =
              "0 8px 32px rgba(56,189,248,0.3)";
          }}
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.248-1.97 9.288c-.145.658-.537.818-1.084.508l-3-2.21-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.12L7.088 13.61l-2.967-.924c-.644-.204-.657-.644.136-.953l11.57-4.461c.537-.194 1.006.131.735.976z" />
          </svg>
          Open in Telegram
        </a>
      </div>

      {/* Features grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 16,
          maxWidth: 680,
          width: "100%",
          marginTop: 56,
        }}
      >
        {[
          { icon: "🆓", title: "Free Pick", desc: "Best single bet of the day — no signup needed" },
          { icon: "💎", title: "VIP Slip", desc: "4-leg accumulator with deep form analysis" },
          { icon: "🏆", title: "Top Leagues", desc: "Premier League, Champions League, La Liga & more" },
          { icon: "🤖", title: "AI Powered", desc: "GPT-4o analyses form, H2H and tactical data" },
          { icon: "📊", title: "Win Tracking", desc: "All picks tracked and settled automatically" },
          { icon: "⚡", title: "Daily Updates", desc: "Fresh predictions every morning" },
        ].map((f) => (
          <div
            key={f.title}
            style={{
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: 16,
              padding: "20px 18px",
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 28, marginBottom: 8 }}>{f.icon}</div>
            <div style={{ fontWeight: 700, marginBottom: 4, fontSize: "0.95rem" }}>
              {f.title}
            </div>
            <div style={{ color: "#94a3b8", fontSize: "0.82rem", lineHeight: 1.5 }}>
              {f.desc}
            </div>
          </div>
        ))}
      </div>

      {/* Status badge */}
      <div
        style={{
          marginTop: 48,
          display: "flex",
          alignItems: "center",
          gap: 8,
          background: "rgba(34,197,94,0.1)",
          border: "1px solid rgba(34,197,94,0.25)",
          borderRadius: 50,
          padding: "8px 20px",
          fontSize: "0.85rem",
          color: "#4ade80",
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: "#4ade80",
            display: "inline-block",
            boxShadow: "0 0 8px #4ade80",
          }}
        />
        Bot is live · @Edgeprediction_bot
      </div>

      <p
        style={{
          marginTop: 40,
          color: "#475569",
          fontSize: "0.75rem",
          textAlign: "center",
        }}
      >
        ⚠️ Predictions are for entertainment purposes only. Bet responsibly. 18+.
      </p>
    </div>
  );
}
