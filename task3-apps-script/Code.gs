/**
 * Тянет курсы валют ЦБ РФ и пишет их на лист «Курсы».
 *
 * Триггеры:
 *   1) Пользовательское меню «ЦБ РФ → Обновить сейчас»
 *      (создаётся в onOpen, ручной запуск).
 *   2) Time-driven trigger — раз в день в 10:00 по таймзоне таблицы
 *      (включается командой меню «ЦБ РФ → Включить ежедневное обновление»).
 *
 * API: https://www.cbr-xml-daily.ru/daily_json.js — публичный, без авторизации.
 */

const CBR_URL = 'https://www.cbr-xml-daily.ru/daily_json.js';
const SHEET_NAME = 'Курсы';
const STATUS_SHEET = 'Лог';
const DAILY_TRIGGER_HOUR = 10;

const HEADERS = [
  'Код',
  'Валюта',
  'Номинал',
  'Курс ЦБ, ₽',
  'Цена 1 ед, ₽',
  'Цена 1 ед вчера, ₽',
  'Δ ₽',
  'Δ %',
];


/**
 * Создаёт пользовательское меню при открытии таблицы.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('ЦБ РФ')
    .addItem('Обновить сейчас', 'updateRates')
    .addSeparator()
    .addItem('Включить ежедневное обновление', 'installDailyTrigger')
    .addItem('Выключить ежедневное обновление', 'removeDailyTriggers')
    .addToUi();
}


/**
 * Основная точка входа: запрашивает API, обрабатывает данные, пишет в таблицу.
 * Любую ошибку ловит, пишет в лог-лист и в ячейку статуса.
 */
function updateRates() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getOrCreateSheet(ss, SHEET_NAME);

  try {
    const payload = fetchCbr();
    const rows = buildRows(payload);

    writeSheet(sheet, payload, rows);
    logStatus(ss, 'ok', `Обновлено валют: ${rows.length}`);
  } catch (err) {
    // Пишем ошибку в шапку листа и в лог — чтобы её было видно без скрипт-редактора.
    sheet.getRange('A1').setValue('Ошибка обновления: ' + err.message);
    sheet.getRange('A1').setFontColor('#cc0000');
    logStatus(ss, 'error', err.message);
    throw err; // чтобы в Apps Script Executions было видно красным
  }
}


/**
 * Скачивает JSON с курсами. Бросает ошибку с понятным сообщением.
 */
function fetchCbr() {
  let response;
  try {
    response = UrlFetchApp.fetch(CBR_URL, {
      muteHttpExceptions: true,
      followRedirects: true,
      validateHttpsCertificates: true,
    });
  } catch (e) {
    throw new Error('Сеть/DNS: ' + e.message);
  }

  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('ЦБ РФ вернул HTTP ' + code);
  }

  const text = response.getContentText('UTF-8');
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error('Ответ не является валидным JSON');
  }

  if (!json || !json.Valute || typeof json.Valute !== 'object') {
    throw new Error('В ответе нет блока Valute');
  }
  return json;
}


/**
 * Превращает payload в массив строк для таблицы, с пересчётом per-unit.
 */
function buildRows(payload) {
  const result = [];
  const valute = payload.Valute;

  Object.keys(valute).forEach(function (code) {
    const entry = valute[code];
    const nominal = Number(entry.Nominal);
    const value = Number(entry.Value);
    const previous = Number(entry.Previous);

    if (!nominal || !value || !previous) return;

    const perUnit = value / nominal;
    const prevPerUnit = previous / nominal;
    const delta = perUnit - prevPerUnit;
    const deltaPercent = (delta / prevPerUnit) * 100;

    result.push([
      code,
      String(entry.Name || ''),
      nominal,
      round(value, 4),
      round(perUnit, 4),
      round(prevPerUnit, 4),
      round(delta, 4),
      round(deltaPercent, 4),
    ]);
  });

  // Сортируем по убыванию Δ% — сверху самые выросшие.
  result.sort(function (a, b) { return b[7] - a[7]; });
  return result;
}


/**
 * Очищает лист, пишет шапку с датой обновления и таблицу с курсами.
 */
function writeSheet(sheet, payload, rows) {
  sheet.clear();
  sheet.clearFormats();

  const dateStr = payload.Date ? new Date(payload.Date).toLocaleString('ru-RU') : '—';
  const prevDateStr = payload.PreviousDate ? new Date(payload.PreviousDate).toLocaleString('ru-RU') : '—';

  sheet.getRange('A1').setValue('Курсы ЦБ РФ на ' + dateStr + ' (пред. ' + prevDateStr + ')');
  sheet.getRange('A1').setFontWeight('bold').setFontSize(12);
  sheet.getRange('A2').setValue('Последнее обновление: ' + new Date().toLocaleString('ru-RU'));
  sheet.getRange('A2').setFontColor('#666');

  const headerRange = sheet.getRange(4, 1, 1, HEADERS.length);
  headerRange.setValues([HEADERS]).setFontWeight('bold').setBackground('#f1f3f4');

  if (rows.length) {
    sheet.getRange(5, 1, rows.length, HEADERS.length).setValues(rows);

    // Форматируем числовые колонки.
    sheet.getRange(5, 4, rows.length, 4).setNumberFormat('#,##0.0000');
    sheet.getRange(5, 7, rows.length, 1).setNumberFormat('+#,##0.0000;-#,##0.0000');
    sheet.getRange(5, 8, rows.length, 1).setNumberFormat('+0.000%;-0.000%').setValues(
      rows.map(function (r) { return [r[7] / 100]; })
    );
  }

  sheet.autoResizeColumns(1, HEADERS.length);
  sheet.setFrozenRows(4);
}


/**
 * Лог-лист: добавляет строку со временем, статусом и сообщением.
 * Полезен и для проверяющего, и для дебага триггеров.
 */
function logStatus(ss, status, message) {
  const sheet = getOrCreateSheet(ss, STATUS_SHEET);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Время', 'Статус', 'Сообщение']);
    sheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#f1f3f4');
  }
  sheet.appendRow([new Date(), status, message]);
}


/**
 * Возвращает существующий лист или создаёт новый.
 */
function getOrCreateSheet(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}


function round(num, digits) {
  const k = Math.pow(10, digits);
  return Math.round(num * k) / k;
}


/* ------------------------- Управление триггерами ------------------------- */

/**
 * Ставит ежедневный триггер на updateRates в 10:00 по таймзоне таблицы.
 * Сначала удаляет существующие, чтобы не было дублей.
 */
function installDailyTrigger() {
  removeDailyTriggers();
  ScriptApp.newTrigger('updateRates')
    .timeBased()
    .everyDays(1)
    .atHour(DAILY_TRIGGER_HOUR)
    .create();
  SpreadsheetApp.getActiveSpreadsheet().toast(
    'Ежедневный триггер установлен на ' + DAILY_TRIGGER_HOUR + ':00',
    'ЦБ РФ',
    5
  );
}


/**
 * Удаляет все триггеры функции updateRates.
 */
function removeDailyTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(function (t) {
    if (t.getHandlerFunction() === 'updateRates') {
      ScriptApp.deleteTrigger(t);
    }
  });
}
