// Fictional DEMO sellers C1-C3 (specs: seed data). Labelled "(DEMO)" in name and on every
// screen. Prices are plausible demo values, never market data. The WhatsApp numbers are in the
// Indonesian toll-free 0800 range (no WhatsApp account can sit there), so a demo order can never
// reach a real person by accident.
export const DEMO_IAT = Date.UTC(2026, 11, 5, 17, 0, 0) / 1000; // 2026-12-06 00:00 WIB
export const DEMO_EXP = DEMO_IAT + 180 * 86400;

export const DEMO_SELLERS = {
  C1: {
    cardId: "c1a0000000000001", mirrorIndex: 1, caps: 31,
    bundle: {
      t: 1, n: "Nasi Uduk Bu Sari (DEMO)", g: "Nasi uduk Betawi, ayam goreng, tempe orek",
      l: "Gang depan musala, dekat pangkalan ojek (DEMO)", o: [360, 1260, 0], w: "628000000001",
      lang: "id,en", cur: "IDR",
      m: [["nu", "Nasi uduk biasa", 12000], ["nua", "Nasi uduk ayam goreng", 22000], ["ag", "Ayam goreng", 12000],
          ["to", "Tempe orek", 5000], ["tb", "Telur balado", 6000], ["kr", "Kerupuk", 2000],
          ["et", "Es teh manis", 4000], ["tt", "Teh tawar hangat", 2000]],
      p: "Pesanan di atas 10 porsi harap pesan sehari sebelumnya. Pre-orders above 10 portions need one day's notice.",
    },
  },
  C2: {
    cardId: "c2a0000000000002", mirrorIndex: 2, caps: 15,
    bundle: {
      t: 1, n: "Sate Ayam Pak Darto (DEMO)", g: "Sate ayam bumbu kacang, sate kulit, lontong",
      l: "Pertigaan pasar, gerobak biru (DEMO)", o: [1020, 1380, 0], w: "628000000002",
      lang: "id,en", cur: "IDR",
      m: [["sa10", "Sate ayam 10 tusuk", 25000], ["sa5", "Sate ayam 5 tusuk", 13000],
          ["sk10", "Sate kulit 10 tusuk", 18000], ["lt", "Lontong", 5000]],
      p: "Bumbu kacang terpisah kalau diminta. Peanut sauce on the side on request.",
    },
  },
  C3: {
    cardId: "c3a0000000000003", mirrorIndex: 3, caps: 15,
    bundle: {
      t: 1, n: "Es Teh & Gorengan Mbak Lia (DEMO)", g: "Es teh, es jeruk, gorengan hangat",
      l: "Samping warung Bu Sari (DEMO)", o: [600, 1320, 0], w: "628000000003",
      lang: "id,en", cur: "IDR",
      m: [["et", "Es teh manis", 4000], ["ej", "Es jeruk", 6000], ["bk", "Bakwan", 2000], ["ti", "Tahu isi", 2500]],
    },
  },
};
