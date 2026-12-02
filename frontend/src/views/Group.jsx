import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { t, dateLocale } from '../lib/i18n.js'
import { todayISO, fmtDate } from '../lib/format.js'
import { copyText } from '../lib/clipboard.js'
import Icon from '../components/Icon.jsx'
import DateField from '../components/DateField.jsx'
import { Button, Segmented, Switch, TextField, NumberField } from '../components/ui.jsx'
import { confirmSheet } from '../sheets.jsx'
import { groupOf, fetchGroup, fetchGroups, groupAction, joinLink, showCode, placeOf, rankBy, METRICS, ALIAS_MAX, AREA_MAX, NAME_MAX, challengePresets, startChallenge, deleteChallenge } from '../lib/group.js'
import { EXIDX } from '../lib/exercises.js'
import { exerciseNameText } from '../lib/format.js'
import './Group.css'

// The Group screen (fork module, lib/group.js): your groups, each with its board, a way to create
// one or join one with a code, and for the one who runs a group: rename, a new code, remove someone,
// delete. "Whole server" is the optional board of everyone on the server who shares.

const ui = () => useUI.getState()
const SERVER = '__server'

/** Your groups and, when you share, the whole server's board. Reload with `reload()`. */
export function useGroups(S, range = null) {
  const [groups, setGroups] = useState(null)
  const [server, setServer] = useState(null)
  const [err, setErr] = useState(false)
  const share = groupOf(S).share
  const reload = useCallback(() => {
    const today = todayISO()
    fetchGroups(today, undefined, range).then(g => { setGroups(g); setErr(false) }).catch(() => setErr(true))
    if (share) fetchGroup(today, undefined, range).then(setServer).catch(() => setServer(null)); else setServer(null)
  }, [share, range?.from, range?.to]) // eslint-disable-line react-hooks/exhaustive-deps
  // A switch flipped here is in the profile a moment later (the debounced push), so the boards are asked again shortly after.
  useEffect(() => { const id = setTimeout(reload, 1500); return () => clearTimeout(id) }, [S.group?.lifts, S.group?.body]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reload() }, [reload, (S.workouts || []).length, S.group?.alias, S.group?.area]) // eslint-disable-line react-hooks/exhaustive-deps
  return { groups, server, err, reload }
}

const errorText = r => (r.status === 404 ? t('No group has that code. Check it and try again.')
  : r.status === 409 ? t('That did not work: the group is full, or you are in too many groups.')
    : r.status === 403 ? t('Only the one who runs the group can do that.')
      : t('That did not work. Check your connection and try again.'))

function promptSheet({ title, label, initial = '', max, placeholder, confirm, onSave, upper }) {
  ui().openSheet(close => <PromptSheet {...{ title, label, initial, max, placeholder, confirm, onSave, upper, close }} />)
}
function PromptSheet({ title, label, initial, max, placeholder, confirm, onSave, upper, close }) {
  const [v, setV] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const go = async () => {
    if (!v.trim() || busy) return
    setBusy(true); setMsg('')
    const r = await onSave(v.trim())
    setBusy(false)
    if (r === true) close(); else setMsg(r || '')
  }
  return <>
    <h3>{title}</h3>
    {label && <div className="small dim" style={{ marginBottom: 10 }}>{label}</div>}
    <TextField autoFocus value={v} maxLength={max} placeholder={placeholder} className={upper ? 'grp-code-in' : ''}
      onChange={e => setV(upper ? e.target.value.toUpperCase() : e.target.value)} onKeyDown={e => { if (e.key === 'Enter') go() }} />
    {msg && <div className="small grp-err">{msg}</div>}
    <div style={{ height: 14 }} />
    <Button variant="primary" disabled={!v.trim() || busy} onClick={go}>{confirm}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
  </>
}

export default function Group() {
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const S = useStore(s => s.S)
  const user = useStore(s => s.user)
  const update = useStore(s => s.update)
  const g = groupOf(S)
  const [sel, setSel] = useState('')
  const [period, setPeriod] = useState('week')
  // A range of your own (period 'custom'): the last three months to start with.
  const [range, setRange] = useState(() => { const t0 = todayISO(); const d = new Date(t0 + 'T12:00:00'); d.setMonth(d.getMonth() - 3); return { from: d.toISOString().slice(0, 10), to: t0 } })
  const { groups, server, err, reload } = useGroups(S, period === 'custom' ? range : null)
  const set = patch => update(s => { s.group = { ...groupOf(s), ...patch } })

  const act = async (action, body, done) => {
    const r = await groupAction(action, body)
    if (!r.ok) return errorText(r)
    reload()
    done && done(r.body)
    return true
  }
  const create = () => promptSheet({
    title: t('Create a group'), label: t('Give it a name your people will recognise. You get a code to invite them.'),
    max: NAME_MAX, placeholder: t('Like “Office IT” or “Gym friends”'), confirm: t('Create'),
    onSave: name => act('create', { name }, b => { setSel(b.id); ui().toast(t('Group created')) }),
  })
  const join = (initial = '') => promptSheet({
    title: t('Join a group'), label: t('Type the code someone in the group gave you. The group will see how often you train: workouts, minutes and your streak.'),
    max: 12, placeholder: 'ABCD-EFGH', confirm: t('Join'), upper: true, initial,
    onSave: code => act('join', { code }, b => { setSel(b.id); ui().toast(t('You joined {0}', b.name || t('the group'))) }),
  })

  // A join link (#/group?join=CODE) opens the join prompt with the code filled in.
  useEffect(() => {
    const code = params.get('join')
    if (!code) return
    setParams({}, { replace: true })
    join(code)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const list = groups || []
  const current = sel === SERVER ? null : list.find(x => x.id === sel) || list.find(x => x.id === g.main) || list[0] || null
  const showServer = sel === SERVER || (!current && g.share)
  const board = showServer ? (server?.joined ? { name: t('Whole server'), members: server.members, totals: server.totals, lifts: server.lifts } : null) : current

  return <>
    <div className="hdr"><button className="iconbtn" data-back="/home" onClick={() => nav('/home')} aria-label={t('Home')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginInlineStart: 12 }}><h1>{t('Group')}</h1>
        <div className="sub">{t('Train together: create a group or join one with its code.')}</div></div></div>

    {(list.length > 0 || g.share) && <div className="chips grp-tabs">
      {list.map(x => <button key={x.id} type="button" className={'chip nocap' + (!showServer && current?.id === x.id ? ' on' : '')} onClick={() => setSel(x.id)}>{x.name}</button>)}
      {g.share && <button type="button" className={'chip nocap' + (showServer ? ' on' : '')} onClick={() => setSel(SERVER)}><Icon name="globe" />{t('Whole server')}</button>}
    </div>}

    <div className="grp-actions">
      <Button variant="tinted" icon="plus" onClick={create}>{t('Create a group')}</Button>
      <Button variant="tinted" icon="link" onClick={() => join()}>{t('Join with a code')}</Button>
    </div>

    {err && <div className="card grp-card small dim">{t('The board could not be loaded. Check your connection and try again.')}</div>}
    {groups && !list.length && !g.share && <div className="card grp-card grp-empty"><Icon name="trophy" />
      <div>{t('You are not in a group yet. Create one and invite your friends or colleagues with its code, or join one with a code you got.')}</div></div>}

    {board && <Board board={board} period={period} setPeriod={setPeriod} isOwner={!showServer && current?.isOwner} unit={S.unit === 'lb' ? 'lb' : 'kg'} range={range} setRange={setRange}
      onRemove={m => confirmSheet({ title: t('Remove {0}?', m.alias), message: t('They leave the group and stop seeing its board. They can join again with the code.'), confirmText: t('Remove'), danger: true,
        onConfirm: () => act('remove', { id: current.id, key: m.key }) })} />}

    {!showServer && current && <Challenges group={current} reload={reload} unit={S.unit === 'lb' ? 'lb' : 'kg'} />}

    {!showServer && current && <GroupAdmin group={current} g={g} set={set} act={act} onGone={() => setSel('')} />}

    <section className="card grp-card">
      <h2 className="grp-h">{t('How you appear on the boards')}</h2>
      <div className="grp-fields">
        <label><span>{t('Name on the board')}</span>
          <TextField value={g.alias} maxLength={ALIAS_MAX} placeholder={user?.name || t('Your name')} onChange={e => set({ alias: e.target.value })} /></label>
        <label><span>{t('Team or area (optional)')}</span>
          <TextField value={g.area} maxLength={AREA_MAX} placeholder={t('Like “IT”')} onChange={e => set({ area: e.target.value })} /></label>
      </div>
      <div className="grp-switch">
        <span><b>{t('Also show me on the whole server’s board')}</b>
          <span className="small dim">{t('Everyone on this server who switches this on sees each other, group or not.')}</span></span>
        <Switch checked={g.share} onChange={v => set({ share: !!v })} aria-label={t('Also show me on the whole server’s board')} />
      </div>
      <div className="small dim grp-privacy">{t('Your groups, and the whole server’s board if you are on it, always see how often you train: workouts, minutes, streak, records broken and how much of your week plan you kept.')}</div>
      <div className="grp-switch">
        <span><b>{t('Share my weights')}</b>
          <span className="small dim">{t('The volume you move and your best estimated max on each lift, to compare lifts you do in common.')}</span></span>
        <Switch checked={g.lifts} onChange={v => set({ lifts: !!v })} aria-label={t('Share my weights')} />
      </div>
      <div className="grp-switch">
        <span><b>{t('Share my body weight change')}</b>
          <span className="small dim">{t('Never your weight itself: only its change over 30 days in %, and your lifts per kg of body weight.')}</span></span>
        <Switch checked={g.body} onChange={v => set({ body: !!v })} aria-label={t('Share my body weight change')} />
      </div>
      <div className="small dim grp-privacy">{t('Never shared: your workouts set by set, routines, notes, photos or anything of Wellbeing.')}</div>
    </section>
  </>
}

const LB = 0.45359237
const METRIC_OPTIONS = () => [
  { value: 'workouts', label: t('Workouts'), icon: 'dumbbell' },
  { value: 'minutes', label: t('Minutes'), icon: 'clock' },
  { value: 'volume', label: t('Volume'), icon: 'barbell' },
  { value: 'records', label: t('Records'), icon: 'medal' },
  { value: 'consistency', label: t('Consistency'), icon: 'checkCircle' },
  { value: 'body', label: t('Body weight'), icon: 'scale' },
]

function Board({ board, period, setPeriod, isOwner, onRemove, unit, range, setRange }) {
  const [view, setView] = useState('ranking')
  const [metric, setMetric] = useState('workouts')
  const n = v => Math.round(v).toLocaleString(dateLocale())
  const w = kg => (unit === 'lb' ? kg / LB : kg)
  const { ranked, hidden } = rankBy(board.members, metric, period)
  const get = m => METRICS[metric].get(m, period)
  const shown = m => {
    const v = get(m)
    if (metric === 'workouts') return [n(v), t('{0} min', n(METRICS.minutes.get(m, period)))]
    if (metric === 'minutes') return [t('{0} min', n(v)), '']
    if (metric === 'volume') return [`${n(w(v))} ${unit}`, '']
    if (metric === 'records') return [n(v), v === 1 ? t('1 record') : t('{0} records', n(v))]
    if (metric === 'consistency') return [`${v} %`, t('of the planned days')]
    return [`${v > 0 ? '+' : ''}${v.toLocaleString(dateLocale(), { maximumFractionDigits: 1 })} %`, t('last 30 days')]
  }
  const hiddenWhy = metric === 'volume' ? t('These people do not share their weights.')
    : metric === 'consistency' ? t('These people have no week plan, or train on a loop.')
      : metric === 'body' ? t('These people do not share their body weight, or have no weigh-ins in the last 30 days.') : ''
  return <>
    <section className="card grp-card grp-totals">
      <div><div className="grp-big">{board.totals.week}</div><div className="small dim">{t('Workouts this week, together')}</div></div>
      <div><div className="grp-big">{board.totals.month}</div><div className="small dim">{t('This month, together')}</div></div>
      {board.totals.volMonth > 0
        ? <div><div className="grp-big">{(w(board.totals.volMonth) / 1000).toLocaleString(dateLocale(), { maximumFractionDigits: 1 })} t</div><div className="small dim">{unit === 'lb' ? t('Thousand lb moved this month') : t('Tonnes moved this month')}</div></div>
        : <div><div className="grp-big">{n(board.totals.minMonth / 60)}</div><div className="small dim">{t('Hours this month')}</div></div>}
    </section>
    <Segmented className="grp-seg" value={view} onChange={setView} options={[{ value: 'ranking', label: t('Ranking') }, { value: 'lifts', label: t('Lifts') }]} />
    {view === 'ranking' ? <>
      <div className="chips grp-metrics">
        {METRIC_OPTIONS().map(o => <button key={o.value} type="button" className={'chip nocap' + (metric === o.value ? ' on' : '')} aria-pressed={metric === o.value}
          onClick={() => setMetric(o.value)}><Icon name={o.icon} />{o.label}</button>)}
      </div>
      {metric !== 'body' && <Segmented className="grp-seg" value={period} onChange={setPeriod} options={[{ value: 'week', label: t('This week') }, { value: 'month', label: t('This month') }, { value: 'custom', label: t('Custom') }]} />}
      {metric !== 'body' && period === 'custom' && <div className="grp-range">
        <label><span>{t('From')}</span><DateField compact value={range.from} max={range.to} onChange={v => setRange(r => ({ ...r, from: v }))} label={t('From')} /></label>
        <label><span>{t('To')}</span><DateField compact value={range.to} min={range.from} max={todayISO()} onChange={v => setRange(r => ({ ...r, to: v }))} label={t('To')} /></label>
      </div>}
      <section className="card grp-card">
        {ranked.length > 0 ? <ol className="grp-list">
          {ranked.map((m, i) => {
            const place = placeOf(ranked, i, get)
            const [big, small] = shown(m)
            const good = metric === 'body' ? get(m) < 0 : get(m) > 0
            return <li key={i} className={'grp-row' + (m.me ? ' me' : '')}>
              <span className={'grp-place p' + place}>{place <= 3 && good ? <Icon name="medal" /> : place}</span>
              <span className="grp-who"><span className="grp-name">{m.alias}{m.me && <span className="grp-you">{t('You')}</span>}{m.owner && <Icon name="crown" className="grp-crown" />}</span>
                <span className="small dim">{[m.area, m.streak > 0 ? t('{0} week streak', m.streak) : ''].filter(Boolean).join(' · ')}</span></span>
              <span className="grp-n"><b>{big}</b>{small && <span className="small dim">{small}</span>}</span>
              {isOwner && !m.me && m.key && <button className="iconbtn grp-rm" onClick={() => onRemove(m)} aria-label={t('Remove {0}', m.alias)}><Icon name="xmark" /></button>}
            </li>
          })}
        </ol> : <div className="small dim">{t('Nobody here shares this yet.')}</div>}
        {hidden.length > 0 && <div className="small dim grp-hidden">{hiddenWhy} {hidden.map(m => m.alias).join(', ')}</div>}
        {board.members.length === 1 && <div className="small dim grp-alone">{t('For now it is only you. Share the code below with your friends or colleagues.')}</div>}
      </section>
    </> : <Lifts lifts={board.lifts || []} unit={unit} w={w} />}
  </>
}

/** The lifts two or more people share: each one's best estimated max of the last 90 days, or per kg of body weight. */
function Lifts({ lifts, unit, w }) {
  const [rel, setRel] = useState(false)
  const anyRel = lifts.some(l => l.people.some(p => p.rel != null))
  if (!lifts.length) return <section className="card grp-card small dim">{t('Lifts show up here once two or more people who share their weights do the same exercise. Switch “Share my weights” on below.')}</section>
  return <>
    {anyRel && <div className="grp-switch grp-rel">
      <span><b>{t('Per kg of body weight')}</b><span className="small dim">{t('Fairer between a lighter and a heavier person. Only for those who share their body weight.')}</span></span>
      <Switch checked={rel} onChange={v => setRel(!!v)} aria-label={t('Per kg of body weight')} />
    </div>}
    {lifts.map(l => {
      const rows = rel ? l.people.filter(p => p.rel != null).sort((a, b) => b.rel - a.rel) : l.people
      const name = EXIDX[l.id] ? exerciseNameText(EXIDX[l.id]) : l.name || l.id
      return <section key={l.id} className="card grp-card">
        <h2 className="grp-h grp-lift">{name}</h2>
        <ol className="grp-list">
          {rows.map((p, i) => <li key={i} className={'grp-row' + (p.me ? ' me' : '')}>
            <span className={'grp-place p' + (i + 1)}>{i < 3 ? <Icon name="medal" /> : i + 1}</span>
            <span className="grp-who"><span className="grp-name">{p.alias}{p.me && <span className="grp-you">{t('You')}</span>}</span></span>
            <span className="grp-n"><b>{rel ? `${p.rel.toLocaleString(dateLocale(), { maximumFractionDigits: 2 })} ×` : `${Math.round(w(p.kg)).toLocaleString(dateLocale())} ${unit}`}</b>
              <span className="small dim">{rel ? t('body weight') : t('estimated max')}</span></span>
          </li>)}
        </ol>
        {rel && rows.length < l.people.length && <div className="small dim grp-hidden">{t('{0} more without body weight', l.people.length - rows.length)}</div>}
      </section>
    })}
    <div className="tiny dim grp-foot">{t('Estimated one-rep max (Epley) from the best set of the last 90 days. A guide to compare, not a test.')}</div>
  </>
}

/* ---------------- challenges ---------------- */

const C_METRICS = () => [
  { value: 'workouts', label: t('Workouts') }, { value: 'days', label: t('Days trained') }, { value: 'weeks', label: t('Weeks trained') },
  { value: 'minutes', label: t('Minutes') }, { value: 'volume', label: t('Volume') }, { value: 'records', label: t('Records') },
  { value: 'monthly', label: t('Monthly challenges') }, { value: 'advent', label: t('Advent doors') },
]
const metricName = v => C_METRICS().find(x => x.value === v)?.label || v

/** A value of a challenge as read: "12", "340 min", "4.2 t". */
function cValue(metric, v, unit) {
  const loc = x => Math.round(x).toLocaleString(dateLocale())
  if (metric === 'minutes') return t('{0} min', loc(v))
  if (metric === 'volume') return `${loc(unit === 'lb' ? v / LB : v)} ${unit}`
  return loc(v)
}

/** The group's challenges: each with everyone's progress, ready-made ones to start, and your own. */
function Challenges({ group, reload, unit }) {
  const list = group.challenges || []
  const start = () => ui().openSheet(close => <ChallengeSheet group={group} close={close} reload={reload} />, { wide: true })
  const remove = c => confirmSheet({
    title: t('Delete {0}?', c.title), message: t('It is gone for everyone in the group. Nobody’s training is touched.'), confirmText: t('Delete'), danger: true,
    onConfirm: async () => { const r = await deleteChallenge(group.id, c.id); if (r.ok) reload(); else ui().toast(errorText(r)) },
  })
  return <section className="card grp-card">
    <h2 className="grp-h grp-ch-h"><Icon name="trophy" />{t('Challenges')}
      <button type="button" className="chip nocap wb-goalbtn grp-ch-new" onClick={start}><Icon name="plus" />{t('New')}</button></h2>
    {!list.length && <div className="small dim">{t('Set a goal with dates for the whole group, like 12 workouts this month or the advent calendar together.')}</div>}
    {list.map(c => {
      const span = `${fmtDate(c.from, false, true)} – ${fmtDate(c.to, false, true)}`
      const top = c.team ? c.target : Math.max(c.target, ...c.members.map(m => m.value))
      return <div key={c.id} className={'grp-ch ' + c.status}>
        <div className="grp-ch-t">
          <span><b>{c.title}</b><span className="small dim">{[metricName(c.metric), c.team ? t('as a team') : t('each'), span].join(' · ')}</span></span>
          <span className="grp-ch-s small">{c.status === 'upcoming' ? t('Starts {0}', fmtDate(c.from, false, true)) : c.status === 'ended' ? t('Ended') : t('{0} days left', daysLeft(c.to))}</span>
          {c.canDelete && <button className="iconbtn" onClick={() => remove(c)} aria-label={t('Delete {0}', c.title)}><Icon name="trash" /></button>}
        </div>
        {c.team ? <div className="grp-ch-team">
          <div className="grp-ch-bar"><span style={{ width: Math.min(100, Math.round(c.total / c.target * 100)) + '%' }} className={c.done ? 'done' : ''} /></div>
          <div className="small"><b>{cValue(c.metric, c.total, unit)}</b> <span className="dim">/ {cValue(c.metric, c.target, unit)}{c.done ? ' · ' + t('Done together!') : ''}</span></div>
          <div className="small dim">{c.members.filter(m => m.value > 0).map(m => `${m.alias} ${cValue(c.metric, m.value, unit)}`).join(' · ')}</div>
        </div> : <ol className="grp-ch-list">
          {c.members.map((m, i) => <li key={i} className={m.me ? 'me' : ''}>
            <span className="grp-ch-who">{m.alias}{m.done && <Icon name="check" className="grp-ch-ok" />}</span>
            <span className="grp-ch-bar"><span style={{ width: Math.min(100, Math.round(m.value / Math.max(1, top) * 100)) + '%' }} className={m.done ? 'done' : ''} /></span>
            <span className="grp-ch-v small">{cValue(c.metric, m.value, unit)} <span className="dim">/ {cValue(c.metric, c.target, unit)}</span></span>
            {m.days && <DayGrid from={c.from} to={c.to} days={m.days} />}
          </li>)}
        </ol>}
        {!c.team && c.members.length > 1 && c.done > 0 && <div className="small dim">{t('{0} of {1} made it', c.done, c.members.length)}</div>}
      </div>
    })}
  </section>
}

const daysLeft = to => Math.max(0, Math.round((new Date(to + 'T12:00:00') - new Date(todayISO() + 'T12:00:00')) / 86400000) + 1)

/** One square per day of a short challenge, filled on the days trained (the advent calendar, together). */
function DayGrid({ from, to, days }) {
  const set = new Set(days)
  const out = []
  for (let d = new Date(from + 'T12:00:00'); d <= new Date(to + 'T12:00:00') && out.length < 31; d.setDate(d.getDate() + 1)) out.push(d.toISOString().slice(0, 10))
  return <span className="grp-days" aria-hidden="true">{out.map(d => <i key={d} className={set.has(d) ? 'on' : d > todayISO() ? 'fut' : ''} />)}</span>
}

function ChallengeSheet({ group, close, reload }) {
  const today = todayISO()
  const presets = challengePresets(today)
  const [c, setC] = useState(() => ({ ...presets[0], title: t(presets[0].title) }))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const ok = c.title.trim() && c.target >= 1 && c.from && c.to && c.from <= c.to
  const go = async () => {
    if (!ok || busy) return
    setBusy(true); setMsg('')
    const r = await startChallenge(group.id, { title: c.title.trim(), metric: c.metric, target: Math.round(c.target), team: c.team, from: c.from, to: c.to })
    setBusy(false)
    if (!r.ok) { setMsg(r.status === 409 ? t('This group already has 20 challenges. Delete one first.') : errorText(r)); return }
    reload(); ui().toast(t('Challenge started')); close()
  }
  return <>
    <h3>{t('New challenge')}</h3>
    <div className="small dim" style={{ marginBottom: 8 }}>{t('Start from one of the app’s challenges, or make your own.')}</div>
    <div className="chips grp-presets">
      {presets.map(p => <button key={p.key} type="button" className={'chip nocap' + (c.key === p.key ? ' on' : '')} onClick={() => setC({ ...p, title: t(p.title) })}>{t(p.title)}</button>)}
    </div>
    <div className="wb-form">
      <label><span>{t('Name')}</span><TextField value={c.title} maxLength={60} onChange={e => setC({ ...c, key: '', title: e.target.value })} /></label>
      <label className="grp-col"><span>{t('What counts')}</span>
        <span className="chips grp-presets">{C_METRICS().map(o => <button key={o.value} type="button" className={'chip nocap' + (c.metric === o.value ? ' on' : '')} onClick={() => setC({ ...c, key: '', metric: o.value })}>{o.label}</button>)}</span></label>
      <label><span>{t('Goal')}</span><NumberField value={c.target} decimal={false} onChange={v => setC({ ...c, key: '', target: v || 0 })} /></label>
      <label className="grp-col"><span>{t('Who reaches it')}</span>
        <Segmented value={c.team ? 'team' : 'each'} onChange={v => setC({ ...c, key: '', team: v === 'team' })} options={[{ value: 'each', label: t('Each one') }, { value: 'team', label: t('All together') }]} /></label>
      <label><span>{t('From')}</span><DateField compact value={c.from} max={c.to} onChange={v => setC({ ...c, key: '', from: v })} label={t('From')} /></label>
      <label><span>{t('To')}</span><DateField compact value={c.to} min={c.from} onChange={v => setC({ ...c, key: '', to: v })} label={t('To')} /></label>
    </div>
    {c.metric === 'volume' && <div className="small dim">{t('Only people who share their weights take part in a volume challenge.')}</div>}
    {(c.metric === 'monthly' || c.metric === 'advent') && <div className="small dim">{t('Counts what each one completes in the app’s own challenges, in the Motivation module.')}</div>}
    {msg && <div className="small grp-err">{msg}</div>}
    <div style={{ height: 12 }} />
    <Button variant="primary" disabled={!ok || busy} onClick={go}>{t('Start challenge')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
  </>
}

function GroupAdmin({ group, g, set, act, onGone }) {
  const link = joinLink(group.code)
  const share = async () => {
    const text = t('Join my group “{0}” on openGym: {1} (code {2})', group.name, link, showCode(group.code))
    try { if (navigator.share) { await navigator.share({ title: group.name, text }); return } } catch { /* cancelled */ }
    await copyText(text)
    ui().toast(t('Invitation copied'))
  }
  return <section className="card grp-card">
    <h2 className="grp-h">{group.name} <span className="small dim">· {group.count === 1 ? t('1 person') : t('{0} people', group.count)}</span></h2>
    <div className="grp-code-row">
      <div><div className="small dim">{t('Join code')}</div><div className="grp-code">{showCode(group.code)}</div></div>
      <Button variant="tinted" icon="share" onClick={share}>{t('Invite')}</Button>
    </div>
    <div className="grp-admin">
      {g.main !== group.id && <Button variant="ghost" icon="house" onClick={() => set({ main: group.id })}>{t('Show this group on Home')}</Button>}
      {group.isOwner && <>
        <Button variant="ghost" icon="pencil" onClick={() => promptSheet({ title: t('Rename group'), initial: group.name, max: NAME_MAX, confirm: t('Save'), onSave: name => act('rename', { id: group.id, name }) })}>{t('Rename group')}</Button>
        <Button variant="ghost" icon="reset" onClick={() => confirmSheet({ title: t('New join code?'), message: t('The old code stops working. Everyone already in the group stays.'), confirmText: t('New code'),
          onConfirm: () => act('code', { id: group.id }) })}>{t('New join code')}</Button>
        <Button variant="ghost" icon="trash" className="danger" onClick={() => confirmSheet({ title: t('Delete {0}?', group.name), message: t('The group and its board are gone for everyone in it. Nobody’s training is touched.'), confirmText: t('Delete'), danger: true,
          onConfirm: () => act('delete', { id: group.id }, onGone) })}>{t('Delete group')}</Button>
      </>}
      <Button variant="ghost" icon="signOut" className="dim" onClick={() => confirmSheet({ title: t('Leave {0}?', group.name), message: group.isOwner && group.count > 1 ? t('Someone else in the group will run it from now on. You can join again with the code.') : t('You can join again with the code.'), confirmText: t('Leave'),
        onConfirm: () => act('leave', { id: group.id }, onGone) })}>{t('Leave group')}</Button>
    </div>
  </section>
}
