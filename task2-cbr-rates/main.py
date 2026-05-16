"""
CBR daily currency rates: загружает курсы ЦБ РФ, считает суточные изменения,
выводит топы и сохраняет результат в CSV + JSON.

API: https://www.cbr-xml-daily.ru/daily_json.js
"""

from __future__ import annotations

import csv
import json
import sys
from dataclasses import dataclass, asdict
from datetime import datetime
from pathlib import Path
from typing import Any

import requests

CBR_URL = "https://www.cbr-xml-daily.ru/daily_json.js"
OUTPUT_DIR = Path(__file__).parent / "output"
REQUEST_TIMEOUT = 10  # сек
TOP_N = 5


@dataclass
class CurrencyRate:
    """Курс одной валюты с пересчётом на одну единицу и суточной дельтой."""

    char_code: str
    name: str
    nominal: int
    value_per_unit: float       # текущая цена 1 ед в рублях
    previous_per_unit: float    # вчерашняя цена 1 ед в рублях
    delta_rub: float            # разница в рублях
    delta_percent: float        # разница в %


def fetch_rates(url: str = CBR_URL) -> dict[str, Any]:
    """Скачать JSON с курсами. Бросает RuntimeError при сетевой/HTTP-ошибке."""
    try:
        response = requests.get(url, timeout=REQUEST_TIMEOUT)
        response.raise_for_status()
    except requests.Timeout as e:
        raise RuntimeError(f"Таймаут при запросе к ЦБ РФ ({REQUEST_TIMEOUT} с)") from e
    except requests.ConnectionError as e:
        raise RuntimeError("Нет соединения с api.cbr-xml-daily.ru") from e
    except requests.HTTPError as e:
        raise RuntimeError(f"ЦБ РФ ответил {response.status_code}") from e

    try:
        return response.json()
    except ValueError as e:
        raise RuntimeError("Ответ ЦБ РФ не является валидным JSON") from e


def parse_rates(payload: dict[str, Any]) -> list[CurrencyRate]:
    """Распарсить полезную нагрузку в список CurrencyRate с пересчётом per-unit."""
    valute = payload.get("Valute")
    if not isinstance(valute, dict) or not valute:
        raise RuntimeError("В ответе нет блока 'Valute' или он пуст")

    rates: list[CurrencyRate] = []
    for code, entry in valute.items():
        try:
            nominal = int(entry["Nominal"])
            value = float(entry["Value"])
            previous = float(entry["Previous"])
            name = str(entry["Name"])
        except (KeyError, TypeError, ValueError):
            # Пропускаем кривую запись, не валим весь скрипт.
            print(f"warn: пропустил {code} — некорректные поля", file=sys.stderr)
            continue

        if nominal <= 0 or previous <= 0:
            continue

        value_per_unit = value / nominal
        previous_per_unit = previous / nominal
        delta_rub = value_per_unit - previous_per_unit
        delta_percent = (delta_rub / previous_per_unit) * 100

        rates.append(
            CurrencyRate(
                char_code=code,
                name=name,
                nominal=nominal,
                value_per_unit=round(value_per_unit, 4),
                previous_per_unit=round(previous_per_unit, 4),
                delta_rub=round(delta_rub, 4),
                delta_percent=round(delta_percent, 4),
            )
        )

    if not rates:
        raise RuntimeError("Не удалось распарсить ни одной валюты")
    return rates


def top_movers(rates: list[CurrencyRate], n: int = TOP_N) -> tuple[list[CurrencyRate], list[CurrencyRate]]:
    """Вернуть топ-N валют по росту и по падению."""
    by_change = sorted(rates, key=lambda r: r.delta_percent, reverse=True)
    return by_change[:n], by_change[-n:][::-1]


def print_table(title: str, rates: list[CurrencyRate]) -> None:
    print(f"\n{title}")
    print(f"  {'Код':<5} {'Текущ.':>10} {'Пред.':>10} {'Δ ₽':>10} {'Δ %':>8}  Название")
    print(f"  {'-' * 5} {'-' * 10} {'-' * 10} {'-' * 10} {'-' * 8}  {'-' * 20}")
    for r in rates:
        sign = "+" if r.delta_percent >= 0 else ""
        print(
            f"  {r.char_code:<5} {r.value_per_unit:>10.4f} {r.previous_per_unit:>10.4f} "
            f"{r.delta_rub:>+10.4f} {sign}{r.delta_percent:>7.3f}%  {r.name}"
        )


def save_csv(rates: list[CurrencyRate], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f, delimiter=";")
        writer.writerow(["char_code", "name", "nominal", "value_per_unit",
                         "previous_per_unit", "delta_rub", "delta_percent"])
        for r in rates:
            writer.writerow([r.char_code, r.name, r.nominal, r.value_per_unit,
                             r.previous_per_unit, r.delta_rub, r.delta_percent])


def save_json(payload: dict[str, Any], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def main() -> int:
    # На Windows консоль по умолчанию cp1251 — принудительно переводим stdout/stderr на UTF-8.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8")
            except (AttributeError, OSError):
                pass

    print(f"→ Загружаю курсы с {CBR_URL}")
    try:
        payload = fetch_rates()
        rates = parse_rates(payload)
    except RuntimeError as e:
        print(f"Ошибка: {e}", file=sys.stderr)
        return 1

    date = payload.get("Date", "?")
    previous_date = payload.get("PreviousDate", "?")
    print(f"  На дату: {date}   (предыдущая: {previous_date})")
    print(f"  Всего валют: {len(rates)}")

    gainers, losers = top_movers(rates)
    print_table(f"Топ-{TOP_N} рост к рублю:", gainers)
    print_table(f"Топ-{TOP_N} падение к рублю:", losers)

    # Сохраняем результат.
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    csv_path = OUTPUT_DIR / f"rates_{timestamp}.csv"
    json_path = OUTPUT_DIR / f"summary_{timestamp}.json"

    save_csv(sorted(rates, key=lambda r: r.delta_percent, reverse=True), csv_path)
    save_json(
        {
            "date": date,
            "previous_date": previous_date,
            "total_currencies": len(rates),
            "top_gainers": [asdict(r) for r in gainers],
            "top_losers": [asdict(r) for r in losers],
        },
        json_path,
    )

    print(f"\n✓ Сохранено:")
    print(f"  {csv_path}")
    print(f"  {json_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
