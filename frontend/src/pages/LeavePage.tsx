/**
 * Leave page.
 *
 * Every user sees their own balance and can apply for leave. Requests are routed
 * to the employee's own reporting manager, so the approvals queue is not an
 * HR-only feature — any user with someone reporting to them may see one. HR and
 * Super Admin additionally see every request in the company.
 */
import { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { CalendarDays, Plus, Check, X, Clock } from 'lucide-react';
import { leaveApi } from '../api/features';
import type { HalfDaySlot, LeaveBalance, LeavePreview, LeaveRequest } from '../types';
import { useAuth } from '../context/AuthContext';
import { LEAVE_TYPE_OPTIONS, STATUS_TONE } from '../lib/constants';
import { formatDay } from '../lib/format';
import { staggerContainer, staggerItem } from '../lib/motion';
import { Avatar } from '../components/ui/Avatar';
import { Badge } from '../components/ui/Badge';
import { Spinner } from '../components/ui/Spinner';
import { Modal } from '../components/ui/Modal';
import { PageTransition } from '../components/ui/PageTransition';

const HALF_DAY_LABEL: Record<HalfDaySlot, string> = {
  first_half: 'first half',
  second_half: 'second half',
};

/** "03 Aug 2026", "03 Aug 2026, first half" or "03 Aug 2026 → 07 Aug 2026". */
function formatRange(r: LeaveRequest): string {
  const start = formatDay(r.startDate);
  const end = formatDay(r.endDate);
  if (start !== end) return `${start} → ${end}`;
  return r.halfDay ? `${start}, ${HALF_DAY_LABEL[r.halfDay]}` : start;
}

/** What the reviewer, or whoever cancelled the request, left for the employee. */
function outcomeNote(r: LeaveRequest): string {
  const [by, note] =
    r.status === 'cancelled' ? [r.cancelledBy, r.cancelNote] : [r.reviewedBy, r.reviewNote];
  if (note) return by ? `${by.name}: “${note}”` : `“${note}”`;
  const bySomeoneElse = r.status === 'cancelled' && by && by._id !== r.employee._id;
  return bySomeoneElse ? `by ${by.name}` : '';
}

/** The step a dialog is asking about: turning a request down, or withdrawing it. */
type Pending = { action: 'reject' | 'cancel'; request: LeaveRequest };

export default function LeavePage() {
  const { user, hasRole } = useAuth();
  const isManager = hasRole('super_admin', 'hr_manager');

  const [balance, setBalance] = useState<LeaveBalance[]>([]);
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const load = () => {
    setLoading(true);
    Promise.all([leaveApi.balance(), leaveApi.list()])
      .then(([b, r]) => {
        setBalance(b);
        setRequests(r);
        setError('');
      })
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  /**
   * Requests this user may act on: everything pending for HR, and for everyone
   * else only what was routed to them. Mirrors the server's rule — the server is
   * still the authority; this just avoids showing buttons that would 403.
   */
  const awaitingMe = useMemo(
    () =>
      requests.filter(
        (r) =>
          r.status === 'pending' &&
          r.employee._id !== user?._id &&
          (isManager || r.pendingWith?._id === user?._id),
      ),
    [requests, isManager, user?._id],
  );

  /**
   * Whether to offer "Cancel". The server's rule: HR may cancel anything still
   * standing, everyone else their own, until approved leave has started.
   */
  const canCancel = (r: LeaveRequest) => {
    if (r.status !== 'pending' && r.status !== 'approved') return false;
    if (isManager) return true;
    if (r.employee._id !== user?._id) return false;
    return r.status === 'pending' || new Date(r.startDate) > new Date();
  };

  // A manager who is not HR also sees the requests of their own reports here.
  const showNames = requests.some((r) => r.employee._id !== user?._id);
  const showActions = requests.some(canCancel);

  const approve = async (id: string) => {
    try {
      await leaveApi.decide(id, 'approved');
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (loading) return <Spinner label="Loading leave…" />;

  return (
    <PageTransition>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-800 dark:text-white sm:text-3xl">Leave</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {isManager ? 'Review requests and track your own balance' : 'Apply for leave and track your balance'}
            </p>
          </div>
          <button className="btn-primary" onClick={() => setShowForm(true)}>
            <Plus size={18} /> Request leave
          </button>
        </div>

        {error && <ErrorBanner message={error} />}

        {/* Balance tiles. */}
        <motion.div
          className="grid grid-cols-1 gap-4 sm:grid-cols-3"
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
        >
          {balance.map((b) => (
            <motion.div key={b.type} variants={staggerItem} className="card">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium capitalize text-slate-500 dark:text-slate-400">{b.type} leave</p>
                <CalendarDays size={18} className="text-brand-500" />
              </div>
              <p className="mt-2 text-3xl font-bold text-slate-800 dark:text-white">
                {b.remaining}
                <span className="text-base font-medium text-slate-400"> / {b.allowance} days</span>
              </p>
              {/* Usage bar: approved days solid, still-pending days hatched on
                  top, because pending days are already committed against the
                  allowance and "remaining" reflects that. */}
              <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                <div
                  className="h-full bg-brand-gradient"
                  style={{ width: `${Math.min(100, (b.used / b.allowance) * 100)}%` }}
                />
                <div
                  className="h-full bg-amber-400/70"
                  style={{ width: `${Math.min(100, (b.pending / b.allowance) * 100)}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                {b.used} used
                {b.pending > 0 && <span className="text-amber-500"> · {b.pending} pending</span>}
              </p>
            </motion.div>
          ))}
        </motion.div>

        {/* Approvals queue — shown to whoever the requests are routed to. */}
        {awaitingMe.length > 0 && (
          <section>
            <h2 className="mb-3 flex items-center gap-2 font-semibold text-slate-700 dark:text-slate-200">
              <Clock size={18} className="text-amber-500" /> Awaiting your approval ({awaitingMe.length})
            </h2>
            <div className="space-y-3">
              {awaitingMe.map((r) => (
                <div key={r._id} className="card flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={r.employee.name} src={r.employee.profileImage} size="sm" ring />
                    <div>
                      <p className="font-semibold text-slate-800 dark:text-slate-100">{r.employee.name}</p>
                      <p className="text-xs text-slate-400">
                        <span className="capitalize">{r.type}</span> · {r.days} day(s) · {formatRange(r)}
                      </p>
                      {r.reason && <p className="mt-0.5 text-xs italic text-slate-400">“{r.reason}”</p>}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn-secondary !py-1.5 !text-green-600" onClick={() => approve(r._id)}>
                      <Check size={16} /> Approve
                    </button>
                    <button className="btn-secondary !py-1.5 !text-red-600" onClick={() => setPending({ action: 'reject', request: r })}>
                      <X size={16} /> Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Full request history. */}
        <section>
          <h2 className="mb-3 font-semibold text-slate-700 dark:text-slate-200">
            {isManager ? 'All requests' : showNames ? 'My requests and my team’s' : 'My requests'}
          </h2>
          {requests.length === 0 ? (
            <p className="card text-sm text-slate-500">No leave requests yet.</p>
          ) : (
            <div className="card overflow-hidden p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/60 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
                    <tr>
                      {showNames && <th className="px-5 py-3 font-semibold">Employee</th>}
                      <th className="px-5 py-3 font-semibold">Type</th>
                      <th className="px-5 py-3 font-semibold">Dates</th>
                      <th className="px-5 py-3 font-semibold">Days</th>
                      <th className="px-5 py-3 font-semibold">Status</th>
                      {showActions && <th className="px-5 py-3"><span className="sr-only">Actions</span></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((r) => (
                      <tr key={r._id} className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
                        {showNames && (
                          <td className="px-5 py-3 font-medium text-slate-700 dark:text-slate-200">{r.employee.name}</td>
                        )}
                        <td className="px-5 py-3 capitalize text-slate-600 dark:text-slate-300">{r.type}</td>
                        <td className="whitespace-nowrap px-5 py-3 text-slate-600 dark:text-slate-300">
                          {formatRange(r)}
                        </td>
                        <td className="px-5 py-3 tabular-nums text-slate-600 dark:text-slate-300">{r.days}</td>
                        <td className="px-5 py-3">
                          <Badge tone={STATUS_TONE[r.status]} dot>{r.status}</Badge>
                          {outcomeNote(r) && (
                            <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">{outcomeNote(r)}</p>
                          )}
                        </td>
                        {showActions && (
                          <td className="px-5 py-3 text-right">
                            {canCancel(r) && (
                              <button
                                className="text-sm font-medium text-slate-500 underline-offset-4 hover:text-red-600 hover:underline dark:text-slate-400 dark:hover:text-red-400"
                                onClick={() => setPending({ action: 'cancel', request: r })}
                                aria-label={`Cancel ${r.type} leave, ${formatRange(r)}`}
                              >
                                Cancel
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>

        <LeaveFormModal
          open={showForm}
          onClose={() => setShowForm(false)}
          onCreated={() => {
            setShowForm(false);
            load();
          }}
        />
        <OutcomeModal
          pending={pending}
          ownRequest={pending?.request.employee._id === user?._id}
          onClose={() => setPending(null)}
          onDone={() => {
            setPending(null);
            load();
          }}
        />
      </div>
    </PageTransition>
  );
}

/** Confirms a rejection or a cancellation, with an optional note for the employee. */
function OutcomeModal({
  pending,
  ownRequest,
  onClose,
  onDone,
}: {
  pending: Pending | null;
  ownRequest: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setNote('');
    setError('');
  }, [pending]);

  // Kept while the dialog fades out, when `pending` is already null.
  const [shown, setShown] = useState<Pending | null>(pending);
  if (pending && pending !== shown) setShown(pending);
  if (!shown) return null;

  const { action, request } = shown;
  const rejecting = action === 'reject';

  const confirm = async () => {
    setSaving(true);
    try {
      if (rejecting) await leaveApi.decide(request._id, 'rejected', note.trim());
      else await leaveApi.cancel(request._id, note.trim());
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={pending !== null}
      title={rejecting ? 'Reject leave request' : 'Cancel leave'}
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>{rejecting ? 'Back' : 'Keep it'}</button>
          <button className="btn-danger" onClick={confirm} disabled={saving}>
            {saving ? 'Saving…' : rejecting ? 'Reject request' : 'Cancel leave'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <ErrorBanner message={error} />}
        <p>
          {!ownRequest && <><strong>{request.employee.name}</strong> · </>}
          <span className="capitalize">{request.type}</span> · {request.days} day(s) · {formatRange(request)}
        </p>
        {!rejecting && request.type !== 'unpaid' && (
          <p>{request.days} day(s) will go back to {ownRequest ? 'your' : 'their'} {request.type} leave balance.</p>
        )}
        <div>
          <label className="label" htmlFor="outcome-note">
            {rejecting ? 'Reason (optional, the employee will see it)' : 'Note (optional)'}
          </label>
          <textarea
            id="outcome-note"
            className="input"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={rejecting ? 'Two people are already away that week…' : 'Plans changed…'}
          />
        </div>
      </div>
    </Modal>
  );
}

/** The "apply for leave" modal form. */
function LeaveFormModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [type, setType] = useState<'annual' | 'sick' | 'casual' | 'unpaid'>('annual');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [halfDay, setHalfDay] = useState<HalfDaySlot | ''>('');
  const [reason, setReason] = useState('');
  // Shown inside the dialog: a message on the page would be behind it.
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<LeavePreview | null>(null);

  const singleDay = startDate !== '' && startDate === endDate;
  // Only a single date can be half a day; the choice is dropped with the option.
  const slot = singleDay && halfDay ? halfDay : null;

  useEffect(() => setError(''), [open, type, startDate, endDate, halfDay]);

  // Price the range as soon as both dates are set. Showing "3 working days" up
  // front — and which dates were skipped — means nobody is surprised by the
  // number that comes off their balance.
  useEffect(() => {
    if (!startDate || !endDate || endDate < startDate) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    leaveApi
      .preview({ startDate, endDate, halfDay: slot })
      .then((p) => !cancelled && setPreview(p))
      .catch(() => !cancelled && setPreview(null));

    return () => {
      cancelled = true; // Ignore a slow response for a range the user has moved on from.
    };
  }, [startDate, endDate, slot]);

  const submit = async () => {
    if (!startDate || !endDate) return setError('Please pick a start and end date');
    setSaving(true);
    try {
      await leaveApi.create({ type, startDate, endDate, reason, halfDay: slot });
      setStartDate('');
      setEndDate('');
      setHalfDay('');
      setReason('');
      setPreview(null);
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Request leave"
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={saving}>
            {saving ? 'Submitting…' : 'Submit request'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <ErrorBanner message={error} />}
        <div>
          <label className="label">Leave type</label>
          <select className="input" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            {LEAVE_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Start date</label>
            <input type="date" className="input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className="label">End date</label>
            <input type="date" className="input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>
        {singleDay && (
          <fieldset>
            <legend className="label">How much of the day</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {([['', 'Full day'], ['first_half', 'First half'], ['second_half', 'Second half']] as const).map(([value, label]) => (
                <label key={value} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="half-day"
                    className="accent-brand-600"
                    checked={halfDay === value}
                    onChange={() => setHalfDay(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {preview && (
          <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-3 text-sm dark:border-brand-500/20 dark:bg-brand-500/10">
            <p className="font-semibold text-brand-700 dark:text-brand-300">
              {preview.workingDays} working day{preview.workingDays === 1 ? '' : 's'}
              <span className="font-normal text-slate-500 dark:text-slate-400">
                {' '}
                across {preview.calendarDays} calendar day
                {preview.calendarDays === 1 ? '' : 's'}
              </span>
            </p>
            {preview.excluded.length > 0 && (
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Not charged: {preview.excluded.map((d) => `${d.date} (${d.reason})`).join(', ')}
              </p>
            )}
            {preview.workingDays === 0 && (
              <p className="mt-1 text-xs font-medium text-red-600 dark:text-red-400">
                This range has no working days in it.
              </p>
            )}
          </div>
        )}
        <div>
          <label className="label">Reason (optional)</label>
          <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Family holiday…" />
        </div>
      </div>
    </Modal>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
      {message}
    </div>
  );
}
