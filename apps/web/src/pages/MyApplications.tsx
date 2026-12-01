import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { toQueryString } from '@/lib/api';
import {
  ApplicationStatusBadge,
  EmptyState,
  ErrorMessage,
  Pagination,
  SkeletonList,
  usePageTitle,
} from '@/components/ui';
import { formatBudgetRange, formatRelative } from '@/lib/format';
import type { ApplicationListResponse, ApplicationStatus } from '@/types';

type Tab = {
  key: string;
  label: string;
  status?: ApplicationStatus;
  /** Filters on the job's state rather than the application's. */
  gigStatus?: 'in_progress' | 'completed';
};

// "In progress" and "Completed" split Accepted by what happened to the job,
// which is what the dashboard counts. Linking its "Active gigs" card to
// Accepted showed every accepted application, finished ones included, so a
// card reading 2 opened a list of 4.
const TABS: Tab[] = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending', status: 'pending' },
  { key: 'shortlisted', label: 'Shortlisted', status: 'shortlisted' },
  { key: 'accepted', label: 'Accepted', status: 'accepted' },
  { key: 'in_progress', label: 'In progress', status: 'accepted', gigStatus: 'in_progress' },
  { key: 'completed', label: 'Completed', status: 'accepted', gigStatus: 'completed' },
  { key: 'rejected', label: 'Rejected', status: 'rejected' },
  { key: 'withdrawn', label: 'Withdrawn', status: 'withdrawn' },
];

const GIG_STATE_LABEL: Record<string, { text: string; tone: string }> = {
  in_progress: { text: 'Job in progress', tone: 'bg-gold-50 text-gold-700' },
  completed: { text: 'Job completed', tone: 'bg-emerald-50 text-emerald-700' },
  cancelled: { text: 'Job cancelled', tone: 'bg-slate-100 text-slate-600' },
};

export default function MyApplications() {
  usePageTitle('My applications');

  // The tab lives in the URL so the dashboard can link straight to one.
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.key === params.get('tab')) ?? TABS[0];
  const [page, setPage] = useState(1);

  const path = useMemo(
    () =>
      `/applications${toQueryString({
        status: tab.status,
        gig_status: tab.gigStatus,
        page,
        limit: 20,
      })}`,
    [tab, page]
  );

  const { data, loading, error, refetch } = useApi<ApplicationListResponse>(path);

  return (
    <div>
      <h1 className="text-2xl font-bold">My applications</h1>
      <p className="mb-4 text-sm text-slate-500">Track the gigs you have applied for.</p>

      <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200 pb-px">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => {
              setParams(t.key === 'all' ? {} : { tab: t.key }, { replace: true });
              setPage(1);
            }}
            aria-current={tab.key === t.key ? 'page' : undefined}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition ${
              tab.key === t.key
                ? 'border-ayira-600 text-ayira-700'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && <SkeletonList rows={3} />}
      {!loading && error && <ErrorMessage message={error} onRetry={refetch} />}

      {!loading && !error && data && data.applications.length === 0 && (
        <EmptyState
          title={tab.key === 'all' ? 'No applications yet' : `Nothing under ${tab.label}`}
          description={
            tab.key === 'all'
              ? 'Browse open gigs and apply to the ones that fit your skills.'
              : 'Applications will appear here when they reach this stage.'
          }
          action={
            <Link
              to="/app/gigs"
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-ayira-600 px-4 py-2.5 text-sm font-semibold text-white shadow-card transition-all duration-150 hover:bg-ayira-700 hover:shadow-lift active:scale-[0.98] disabled:pointer-events-none disabled:opacity-55"
            >
              <Search size={16} />
              Browse gigs
            </Link>
          }
        />
      )}

      {!loading && !error && data && data.applications.length > 0 && (
        <>
          <div className="space-y-3">
            {data.applications.map((application) => (
              <Link
                key={application.id}
                to={`/app/gigs/${application.gig_id}`}
                className="block rounded-lg border border-slate-200 bg-white p-4 transition hover:border-ayira-300 hover:shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate font-semibold text-slate-900">
                      {application.gig?.title ?? 'Gig unavailable'}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {application.gig?.employer?.full_name ?? 'Unknown employer'} · applied{' '}
                      {formatRelative(application.created_at)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <ApplicationStatusBadge status={application.status} />
                    {application.status === 'accepted' &&
                      application.gig?.status &&
                      GIG_STATE_LABEL[application.gig.status] && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            GIG_STATE_LABEL[application.gig.status].tone
                          }`}
                        >
                          {GIG_STATE_LABEL[application.gig.status].text}
                        </span>
                      )}
                  </div>
                </div>

                {application.proposed_amount !== null && (
                  <p className="mt-2 text-sm text-slate-600">
                    You asked for{' '}
                    <span className="font-medium text-ayira-700">
                      {formatBudgetRange(
                        application.proposed_amount,
                        application.proposed_amount,
                        application.gig?.currency
                      )}
                    </span>
                  </p>
                )}
              </Link>
            ))}
          </div>
          <Pagination page={data.page} totalPages={data.totalPages} onChange={setPage} />
        </>
      )}
    </div>
  );
}
