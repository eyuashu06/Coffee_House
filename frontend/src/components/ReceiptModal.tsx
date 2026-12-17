'use client';

import React from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useCafe } from '../context/CafeContext';
import { formatOrderType } from '../utils/translations';
import { formatDateTimeForLanguage } from '../utils/ethiopianTime';
import CopyCodeButton from './CopyCodeButton';
import { useBodyScrollLock } from '../utils/useBodyScrollLock';

interface OrderItem {
  id?: number;
  menu_item?: number | null;
  item_name: string;
  variant_name?: string;
  milk_choice?: string;
  unit_price_etb?: string;
  subtotal_etb?: string;
  quantity: number;
  temperature?: string;
  notes?: string;
}

interface Order {
  id: number;
  order_number: string;
  latest_payment?: { status: string; refund_reason?: string } | null;
  /**
   * The backend's answer on whether money was captured, derived from whether any
   * payment for this order succeeded. Reading the newest attempt instead can
   * withhold the receipt from a customer who already paid.
   */
  payment_state?: 'paid' | 'settling' | 'failed' | 'unpaid' | 'refunded';
  order_type: string;
  table_number?: string;
  contact_name: string;
  contact_phone: string;
  delivery_address?: string;
  subtotal_etb?: string;
  discount_etb?: string;
  tax_rate_percent?: string;
  tax_etb?: string;
  delivery_fee_etb?: string;
  total_amount_etb: string;
  status: string;
  scheduled_for?: string | null;
  estimated_prep_minutes?: number | null;
  notes?: string;
  created_at: string;
  items: OrderItem[];
}

interface ReceiptModalProps {
  order: Order | null;
  onClose: () => void;
  mode?: 'receipt' | 'kitchen';
}

const lineTotal = (item: OrderItem) =>
  Number(item.subtotal_etb ?? (Number(item.unit_price_etb || 0) * item.quantity)).toFixed(2);

export default function ReceiptModal({ order, onClose, mode = 'receipt' }: ReceiptModalProps) {
  const { t, tItem, language } = useLanguage();
  const { settings: cafeSettings, primaryLocation } = useCafe();
  const cafeName = t(cafeSettings.cafe_name || 'Buna Hub');
  const birr = language === 'am' ? 'ብር' : 'ETB';

  useBodyScrollLock(Boolean(order));

  if (!order) return null;

  const ref = order.order_number || `ORD-${order.id}`;
  const isKitchen = mode === 'kitchen';
  // A receipt is only ever issued for money that was actually captured.
  const paid = isKitchen
    ? true
    : order.payment_state
    ? order.payment_state === 'paid'
    : order.latest_payment?.status === 'SUCCESS';

  const handlePrint = () => {
    if (typeof window !== 'undefined') {
      window.print();
    }
  };

  const handleDownload = () => {
    if (!paid) return;
    // The downloaded file is a legal-ish artefact the customer keeps, so it is
    // written in the language they were browsing in.
    const text = `====================================
        ${cafeName}
====================================
${t('Receipt Ref:')} ${ref}
${t('Date:')} ${formatDateTimeForLanguage(order.created_at, language, { includeYear: true })}
${t('Type:')} ${formatOrderType(order.order_type, t)} ${order.table_number ? `(${t('Table')} ${order.table_number})` : ''}
${t('Customer:')} ${order.contact_name} (${order.contact_phone})
------------------------------------
${t('ITEMS:')}
${order.items.map(i => `${i.quantity}x ${tItem(i.item_name)}${i.variant_name ? ` (${tItem(i.variant_name)})` : ''} ${i.temperature && i.temperature !== 'Hot' ? `[${t(i.temperature)}]` : ''}${i.milk_choice && i.milk_choice !== 'None' ? `(${t(i.milk_choice)})` : ''} - ${lineTotal(i)} ${birr}`).join('\n')}
------------------------------------
${Number(order.tax_etb || 0) > 0 ? `${t('Tax / VAT')} (${order.tax_rate_percent || '0'}%): ${order.tax_etb} ${birr}\n` : ''}${Number(order.delivery_fee_etb || 0) > 0 ? `${t('Delivery')}: ${order.delivery_fee_etb} ${birr}\n` : ''}${t('TOTAL AMOUNT:')} ${order.total_amount_etb} ${birr}
${t('Status:')} ${t(order.status, order.status)}
====================================
${t('Thank you for visiting')} ${cafeName}!
`;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Receipt_${ref}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4 animate-fade-in overscroll-contain print:static print:bg-white print:p-0">
      <div className=" bg-surface-2 border border-[var(--border)] rounded-2xl p-6 max-w-sm w-full shadow-2xl space-y-4 text-[var(--text)] relative max-h-[92vh] overflow-y-auto overscroll-contain print:shadow-none print:border print:border-black print:bg-white print:text-black print:max-w-none print:max-h-none print:overflow-visible">
        {/* Header Bar */}
        <div className="flex items-center justify-between border-b border-dashed border-[var(--border)] pb-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[var(--accent)] text-2xl print:hidden">
              {isKitchen ? 'skillet' : 'receipt_long'}
            </span>
            <div>
              <h3 className="font-bold text-[var(--accent)] text-sm tracking-wide print:text-black">
                {isKitchen ? t('KITCHEN TICKET', 'የኩሽና ትዕዛዝ ቲኬት') : t('RECEIPT CARD')}
              </h3>
              <div className="flex items-center gap-1.5 text-[10px] text-[var(--muted)] print:text-black">
                <span>{t('Ref:', 'ቁጥር፦')} <span className="font-mono font-bold text-[var(--text)] print:text-black">{ref}</span></span>
                <span className="print:hidden"><CopyCodeButton value={ref} compact /></span>
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-full bg-transparent hover:bg-[var(--accent-soft)] text-[var(--muted)] transition-colors print:hidden"
            title={t('Close')}
          >
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        </div>

        {/* Thermal Receipt Content Card */}
        {!paid ? (
          <div className="bg-red-950/50 border border-red-800 rounded-xl p-4 text-xs text-red-200 space-y-2">
            <p className="font-bold flex items-center gap-2">
              <i className="ph ph-warning-octagon"></i> {t('Payment not completed')}
            </p>
            <p>
              {t('Order')} {ref} — {t('has not been paid for yet, so a receipt cannot be issued. The receipt becomes available as soon as the payment is confirmed.', 'እስካሁን አልተከፈለም፣ ስለዚህ ደረሰኝ መስጠት አይቻልም። ክፍያው ከተረጋገጠ በኋላ ደረሰኙ ይገኛል።')}
            </p>
          </div>
        ) : (
        <div className=" bg-surface-2 border border-[var(--border)] rounded-xl p-4 font-mono text-xs text-[var(--muted)] space-y-3 shadow-inner">
          <div className="text-center border-b border-dashed border-[var(--border)] pb-2">
            <p className="font-bold text-sm text-[var(--accent)]">{cafeName}</p>
            <p className="text-[10px] text-[var(--muted)]">{t(primaryLocation?.address || 'Bole Medhanialem, Addis Ababa')}</p>
            <p className="text-[10px] text-[var(--muted)]">{formatDateTimeForLanguage(order.created_at, language, { includeYear: true })}</p>
          </div>

          <div className="text-[11px] space-y-0.5 border-b border-dashed border-[var(--border)] pb-2">
            <p>{t('Order Type:')} <span className="font-bold text-[var(--text)] print:text-black">{formatOrderType(order.order_type, t)}</span> {order.table_number && `(${t('Table')} ${order.table_number})`}</p>
            <p>{t('Customer:')} <span className="text-[var(--text)] print:text-black">{order.contact_name}</span></p>
            <p>{t('Phone:')} <span className="text-[var(--text)] print:text-black">{order.contact_phone}</span></p>
            {order.delivery_address && (
              <p>{t('Address:')} <span className="text-[var(--text)] print:text-black">{order.delivery_address}</span></p>
            )}
            {order.scheduled_for && (
              <p className="font-bold text-[var(--accent)] print:text-black">
                {t('Scheduled For:', 'የታቀደበት ሰዓት፦')} {formatDateTimeForLanguage(order.scheduled_for, language, { includeYear: true })}
              </p>
            )}
            {isKitchen && order.estimated_prep_minutes && (
              <p className="font-bold">
                {t('Target Prep:', 'የዝግጅት ጊዜ፦')} {order.estimated_prep_minutes} {t('min')}
              </p>
            )}
            {order.notes && (
              <p className="italic">{t('Order Note:', 'ማስታወሻ፦')} {order.notes}</p>
            )}
          </div>

          <div className="space-y-1.5 py-1 border-b border-dashed border-[var(--border)] max-h-48 overflow-y-auto overscroll-contain pr-1 print:max-h-none print:overflow-visible">
            {order.items.map((item, idx) => (
              <div key={idx} className="space-y-0.5 text-[11px]">
                <div className="flex justify-between items-center gap-2">
                  <span className={isKitchen ? 'font-bold text-[var(--text)] print:text-black' : 'truncate max-w-[180px]'}>
                    {item.quantity}x {tItem(item.item_name)}
                    {item.variant_name ? ` (${tItem(item.variant_name)})` : ''}
                    {item.temperature ? ` [${t(item.temperature)}]` : ''}
                    {item.milk_choice && item.milk_choice !== 'None' ? ` · ${t(item.milk_choice)}` : ''}
                  </span>
                  {!isKitchen && (
                    <span className="font-bold text-[var(--accent)] print:text-black shrink-0">{lineTotal(item)} {birr}</span>
                  )}
                </div>
                {item.notes && (
                  <p className="text-[10px] italic pl-3 text-[var(--muted)] print:text-black">- {item.notes}</p>
                )}
              </div>
            ))}
          </div>

          {!isKitchen && (
            <>
              {(Number(order.tax_etb || 0) > 0 || Number(order.delivery_fee_etb || 0) > 0) && (
                <div className="space-y-1 pt-1 text-[11px] text-[var(--muted)] print:text-black">
                  {order.subtotal_etb && (
                    <div className="flex justify-between">
                      <span>{t('Subtotal')}</span>
                      <span>{order.subtotal_etb} {birr}</span>
                    </div>
                  )}
                  {Number(order.tax_etb || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>{t('Tax / VAT')} ({order.tax_rate_percent || '0'}%)</span>
                      <span>{order.tax_etb} {birr}</span>
                    </div>
                  )}
                  {Number(order.delivery_fee_etb || 0) > 0 && (
                    <div className="flex justify-between">
                      <span>{t('Delivery')}</span>
                      <span>{order.delivery_fee_etb} {birr}</span>
                    </div>
                  )}
                </div>
              )}
              <div className="flex justify-between items-center pt-1 font-bold text-sm text-[var(--accent)] print:text-black">
                <span>{t('TOTAL AMOUNT:')}</span>
                <span>{order.total_amount_etb} {birr}</span>
              </div>
              <div className="pt-1 border-t border-dashed border-[var(--border)] text-[10px]">
                {order.payment_state === 'refunded'
                  ? `${t('Refunded', 'ተመላሽ ተደርጓል')}${order.latest_payment?.refund_reason ? ` · ${order.latest_payment.refund_reason}` : ''}`
                  : `${t('Paid', 'ተከፍሏል')} · ${order.latest_payment?.status === 'SUCCESS' ? t('confirmed') : ''}`}
              </div>
            </>
          )}
        </div>
        )}

        {/* Footer Actions inside Card Popup */}
        <div className="flex gap-2.5 pt-2 print:hidden">
          {paid && (
            <button
              type="button"
              onClick={handlePrint}
              className="flex-1 py-3 px-4 bg-[var(--accent)] hover:brightness-110 text-[var(--accent-contrast)] font-bold text-xs uppercase tracking-wider rounded-full flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-95 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">print</span>
              <span>{t('Print', 'አትም')}</span>
            </button>
          )}
          {!isKitchen && paid && (
            <button
              type="button"
              onClick={handleDownload}
              className="flex-1 py-3 px-4 border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent-soft)] font-bold text-xs uppercase tracking-wider rounded-full flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">download</span>
              <span>{t('Download')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="py-3 px-5 bg-transparent border border-[var(--border)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[var(--muted)] font-bold text-xs uppercase tracking-wider rounded-full transition-all cursor-pointer"
          >
            {t('Close')}
          </button>
        </div>
      </div>
    </div>
  );
}
