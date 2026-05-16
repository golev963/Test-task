// Калькулятор заработка стримера.
// Логика: грязный доход → удержание комиссии студии → стажевый бонус → налог → перевод в рубли.

const CBR_URL = "https://www.cbr-xml-daily.ru/daily_json.js";
const STORAGE_KEY = "streamer-calc-v1";
const WEEKS_PER_MONTH = 4.345; // среднее число недель в месяце (52/12)

const TAX_RATES = {
  none: 0,
  npd: 0.06,
  ndfl: 0.13,
};

// Прогрессивная шкала надбавки за стаж (порог в месяцах → % от чистого).
const BONUS_TIERS = [
  { months: 12, bonus: 0.20, label: "12 мес+ → +20%" },
  { months: 6, bonus: 0.15, label: "6 мес → +15%" },
  { months: 3, bonus: 0.10, label: "3 мес → +10%" },
  { months: 1, bonus: 0.05, label: "1 мес → +5%" },
  { months: 0, bonus: 0, label: "0–1 мес → без надбавки" },
];

const form = document.getElementById("calc-form");
const fetchRateBtn = document.getElementById("fetch-rate");
const resetBtn = document.getElementById("reset");
const rateInfo = document.getElementById("rate-info");
const bonusHint = document.getElementById("bonus-hint");
const breakdownBody = document.getElementById("breakdown-body");

const netMonth = document.getElementById("net-month");
const netDay = document.getElementById("net-day");
const netHour = document.getElementById("net-hour");

function readInputs() {
  const fd = new FormData(form);
  return {
    hoursPerDay: Number(fd.get("hours")),
    daysPerWeek: Number(fd.get("days")),
    earningsPerHourUsd: Number(fd.get("earnings")),
    commissionPercent: Number(fd.get("commission")),
    experienceMonths: Number(fd.get("experience")),
    taxRegime: String(fd.get("tax")),
    usdRubRate: Number(fd.get("rate")),
  };
}

function pickBonusTier(months) {
  return BONUS_TIERS.find((t) => months >= t.months) || BONUS_TIERS[BONUS_TIERS.length - 1];
}

function calculate(input) {
  const hoursPerMonth = input.hoursPerDay * input.daysPerWeek * WEEKS_PER_MONTH;

  const grossUsd = input.earningsPerHourUsd * hoursPerMonth;
  const grossRub = grossUsd * input.usdRubRate;

  const commission = grossRub * (input.commissionPercent / 100);
  const afterCommission = grossRub - commission;

  const tier = pickBonusTier(input.experienceMonths);
  const bonus = afterCommission * tier.bonus;
  const afterBonus = afterCommission + bonus;

  const taxRate = TAX_RATES[input.taxRegime] ?? 0;
  const tax = afterBonus * taxRate;
  const net = afterBonus - tax;

  const daysPerMonth = input.daysPerWeek * WEEKS_PER_MONTH;
  const netPerDay = net / daysPerMonth;
  const netPerHour = net / hoursPerMonth;

  return {
    hoursPerMonth,
    grossUsd,
    grossRub,
    commission,
    afterCommission,
    tier,
    bonus,
    afterBonus,
    tax,
    taxRate,
    net,
    netPerDay,
    netPerHour,
  };
}

const formatRub = (v) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(v);

const formatUsd = (v) =>
  new Intl.NumberFormat("ru-RU", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(v);

function render(result, input) {
  netMonth.textContent = formatRub(result.net);
  netDay.textContent = formatRub(result.netPerDay);
  netHour.textContent = formatRub(result.netPerHour);

  const rows = [
    ["Часов в месяц", `${result.hoursPerMonth.toFixed(1)} ч`],
    ["Грязный доход (USD)", formatUsd(result.grossUsd)],
    [`Грязный доход (RUB по ${input.usdRubRate.toFixed(2)} ₽)`, formatRub(result.grossRub)],
    [`− комиссия студии (${input.commissionPercent}%)`, `−${formatRub(result.commission)}`],
    ["После комиссии", formatRub(result.afterCommission)],
    [`+ стажевый бонус (${(result.tier.bonus * 100).toFixed(0)}%)`, `+${formatRub(result.bonus)}`],
    ["После бонуса", formatRub(result.afterBonus)],
    [`− налог (${(result.taxRate * 100).toFixed(0)}%)`, `−${formatRub(result.tax)}`],
    ["Чистыми за месяц", formatRub(result.net)],
  ];

  breakdownBody.innerHTML = rows
    .map(([label, value]) => `<tr><td>${label}</td><td class="num">${value}</td></tr>`)
    .join("");

  // Подсказка про следующую ступень бонуса.
  const nextTier = [...BONUS_TIERS].reverse().find((t) => t.months > input.experienceMonths);
  if (nextTier) {
    const remaining = nextTier.months - input.experienceMonths;
    bonusHint.textContent =
      `До следующей ступени бонуса (+${(nextTier.bonus * 100).toFixed(0)}%): ${remaining} мес.`;
  } else {
    bonusHint.textContent = "Достигнута максимальная ступень бонуса.";
  }
}

async function fetchCbrRate() {
  rateInfo.classList.remove("success", "error");
  rateInfo.textContent = "Загружаю курс с ЦБ РФ…";
  try {
    const res = await fetch(CBR_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const usd = data?.Valute?.USD;
    if (!usd || !Number.isFinite(usd.Value)) {
      throw new Error("В ответе нет курса USD");
    }
    const value = Number(usd.Value.toFixed(2));
    form.elements.rate.value = value;
    const dateStr = new Date(data.Date).toLocaleDateString("ru-RU");
    rateInfo.textContent = `Курс ЦБ РФ на ${dateStr}: ${value.toFixed(2)} ₽ за $1`;
    rateInfo.classList.add("success");
  } catch (err) {
    rateInfo.textContent = `Не удалось получить курс: ${err.message}. Введите вручную.`;
    rateInfo.classList.add("error");
  }
}

function saveToStorage(input) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(input));
  } catch {
    // ignore quota / private mode
  }
}

function loadFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    const f = form.elements;
    if (data.hoursPerDay != null) f.hours.value = data.hoursPerDay;
    if (data.daysPerWeek != null) f.days.value = data.daysPerWeek;
    if (data.earningsPerHourUsd != null) f.earnings.value = data.earningsPerHourUsd;
    if (data.commissionPercent != null) f.commission.value = data.commissionPercent;
    if (data.experienceMonths != null) f.experience.value = data.experienceMonths;
    if (data.taxRegime) f.tax.value = data.taxRegime;
    if (data.usdRubRate != null) f.rate.value = data.usdRubRate;
  } catch {
    // ignore parse errors
  }
}

function handleSubmit(event) {
  event.preventDefault();
  const input = readInputs();
  const result = calculate(input);
  render(result, input);
  saveToStorage(input);
}

function handleReset() {
  form.reset();
  localStorage.removeItem(STORAGE_KEY);
  netMonth.textContent = netDay.textContent = netHour.textContent = "—";
  breakdownBody.innerHTML =
    '<tr><td colspan="2" class="empty">Заполните форму и нажмите «Рассчитать».</td></tr>';
  bonusHint.textContent = "";
  rateInfo.textContent = "Курс по умолчанию. Нажмите «ЦБ РФ», чтобы подтянуть актуальный.";
  rateInfo.classList.remove("success", "error");
}

form.addEventListener("submit", handleSubmit);
fetchRateBtn.addEventListener("click", fetchCbrRate);
resetBtn.addEventListener("click", handleReset);

loadFromStorage();
// Автоматический пересчёт при загрузке, если есть сохранённые значения.
if (localStorage.getItem(STORAGE_KEY)) {
  form.dispatchEvent(new Event("submit"));
}
