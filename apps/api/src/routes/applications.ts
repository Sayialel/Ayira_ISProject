import { Router } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../lib/supabase';
import { asyncHandler } from '../lib/asyncHandler';
import { AppError } from '../middleware/errorHandler';
import { notify, NotificationType } from '../lib/notify';
import { requireRole } from '../middleware/auth';
import {
  requireUser,
  userClient,
  assertNoDbError,
  paginationSchema,
  toRange,
  buildPageMeta,
  PG_UNIQUE_VIOLATION,
} from '../lib/http';
import type { ApplicationRow, ApplicationStatus, GigRow } from '../types/database';

export const applicationRouter = Router();

const uuid = z.string().uuid();

const GIG_EMBED =
  'gig:gigs!inner(id, title, category, status, budget_min, budget_max, currency, deadline, location, is_remote, employer_id, employer:users!employer_id(id, full_name, avatar_url))';
const WORKER_EMBED =
  'worker:users!worker_id(id, full_name, avatar_url, skills, location, reputation_score, is_verified)';

const createApplicationSchema = z.object({
  gig_id: uuid,
  cover_letter: z.string().trim().min(20, 'Cover letter must be at least 20 characters'),
  proposed_amount: z.number().positive('Proposed amount must be greater than zero'),
});

const listQuerySchema = paginationSchema.extend({
  status: z
    .enum(['pending', 'shortlisted', 'accepted', 'rejected', 'withdrawn'])
    .optional(),
  gig_id: uuid.optional(),
  // The state of the job itself, which "accepted" does not tell you: an
  // accepted application is on a gig that is either still in progress or
  // finished. The dashboard counts these separately, so it links here with
  // this filter rather than to every accepted application.
  gig_status: z.enum(['open', 'in_progress', 'completed', 'cancelled']).optional(),
});

const statusSchema = z.object({
  status: z.enum(['shortlisted', 'accepted', 'rejected', 'withdrawn']),
});

/**
 * Which status changes each side may make, keyed by the current status.
 * Terminal statuses (accepted, rejected, withdrawn) are absent, so they cannot
 * be changed again by either party.
 */
const EMPLOYER_TRANSITIONS: Record<string, ApplicationStatus[]> = {
  pending: ['shortlisted', 'accepted', 'rejected'],
  shortlisted: ['accepted', 'rejected'],
};

const WORKER_TRANSITIONS: Record<string, ApplicationStatus[]> = {
  pending: ['withdrawn'],
  shortlisted: ['withdrawn'],
};

// POST /api/applications — apply to a gig (workers only)
applicationRouter.post(
  '/',
  requireRole('worker'),
  asyncHandler(async (req, res) => {
    const { userId } = requireUser(req);
    const body = createApplicationSchema.parse(req.body);

    const { data: gig, error: gigError } = await supabaseAdmin
      .from('gigs')
      .select('id, employer_id, status')
      .eq('id', body.gig_id)
      .maybeSingle();

    assertNoDbError(gigError, 'Failed to load gig');
    if (!gig) throw new AppError('Gig not found', 404);
    if (gig.employer_id === userId) {
      throw new AppError('You cannot apply to your own gig', 400);
    }
    if (gig.status !== 'open') {
      throw new AppError('This gig is no longer accepting applications', 409);
    }

    const { data, error } = await userClient(req)
      .from('applications')
      .insert({
        gig_id: body.gig_id,
        worker_id: userId,
        cover_letter: body.cover_letter,
        proposed_amount: body.proposed_amount,
        status: 'pending',
      })
      .select(`*, ${GIG_EMBED}`)
      .single();

    // The UNIQUE(gig_id, worker_id) constraint is the real guard against double
    // applications; translate it into a message the UI can show.
    if (error?.code === PG_UNIQUE_VIOLATION) {
      throw new AppError('You have already applied to this gig', 409);
    }
    assertNoDbError(error, 'Failed to submit application');

    // The employer had no way to learn an application had arrived short of
    // reloading their gig page.
    notify({
      userId: gig.employer_id,
      type: 'application_received',
      title: 'New application',
      body: 'Someone applied to one of your gigs.',
      data: { gig_id: body.gig_id, application_id: data?.id },
    });

    res.status(201).json({ data });
  })
);

// GET /api/applications — the caller's applications (worker) or applications to
// their gigs (employer)
applicationRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { userId, role } = requireUser(req);
    const q = listQuerySchema.parse(req.query);
    const { from, to } = toRange(q.page, q.limit);
    const isEmployer = role === 'employer';

    let query = userClient(req)
      .from('applications')
      .select(`*, ${GIG_EMBED}, ${WORKER_EMBED}`, { count: 'exact' });

    if (isEmployer) {
      query = query.eq('gig.employer_id', userId);
    } else {
      query = query.eq('worker_id', userId);
    }

    if (q.status) query = query.eq('status', q.status);
    if (q.gig_id) query = query.eq('gig_id', q.gig_id);
    if (q.gig_status) query = query.eq('gig.status', q.gig_status);

    // Employers read this grouped by gig, so sort by gig first for them.
    if (isEmployer) query = query.order('gig_id', { ascending: true });

    const { data, error, count } = await query
      .order('created_at', { ascending: false })
      .range(from, to);

    assertNoDbError(error, 'Failed to load applications');

    res.json({
      data: {
        applications: data ?? [],
        ...buildPageMeta(count ?? 0, q.page, q.limit),
      },
    });
  })
);

// GET /api/applications/:id — a single application with gig and worker details
applicationRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const { userId } = requireUser(req);
    const parsed = uuid.safeParse(req.params.id);
    if (!parsed.success) throw new AppError('Application not found', 404);

    const { data, error } = await supabaseAdmin
      .from('applications')
      .select(`*, ${GIG_EMBED}, ${WORKER_EMBED}`)
      .eq('id', parsed.data)
      .maybeSingle();

    assertNoDbError(error, 'Failed to load application');
    if (!data) throw new AppError('Application not found', 404);

    const row = data as unknown as ApplicationRow & { gig: Pick<GigRow, 'employer_id'> };
    if (row.worker_id !== userId && row.gig?.employer_id !== userId) {
      throw new AppError('Application not found', 404);
    }

    res.json({ data });
  })
);

// PATCH /api/applications/:id/status — shortlist, accept, reject or withdraw
applicationRouter.patch(
  '/:id/status',
  asyncHandler(async (req, res) => {
    const { userId } = requireUser(req);
    const parsed = uuid.safeParse(req.params.id);
    if (!parsed.success) throw new AppError('Application not found', 404);
    const { status: nextStatus } = statusSchema.parse(req.body);

    const { data: application, error } = await supabaseAdmin
      .from('applications')
      .select('*, gig:gigs!inner(id, employer_id, status, title)')
      .eq('id', parsed.data)
      .maybeSingle();

    assertNoDbError(error, 'Failed to load application');
    if (!application) throw new AppError('Application not found', 404);

    const row = application as unknown as ApplicationRow & {
      gig: Pick<GigRow, 'id' | 'employer_id' | 'status' | 'title'>;
    };

    const isEmployer = row.gig.employer_id === userId;
    const isWorker = row.worker_id === userId;
    if (!isEmployer && !isWorker) throw new AppError('Application not found', 404);

    const allowed = isEmployer
      ? (EMPLOYER_TRANSITIONS[row.status] ?? [])
      : (WORKER_TRANSITIONS[row.status] ?? []);

    if (!allowed.includes(nextStatus)) {
      throw new AppError(
        `Cannot change an application from "${row.status}" to "${nextStatus}"`,
        409
      );
    }

    if (nextStatus === 'accepted' && row.gig.status !== 'open') {
      throw new AppError(
        `This gig is "${row.gig.status}" and can no longer hire an applicant`,
        409
      );
    }

    if (nextStatus === 'accepted') {
      // Hiring touches three rows and must not half-succeed, so it runs as one
      // transaction inside Postgres (migration 012). Ownership was verified
      // above — the function itself is SECURITY DEFINER and trusts its caller.
      const { error: rpcError } = await supabaseAdmin.rpc('accept_application', {
        p_application_id: row.id,
      });

      if (rpcError) {
        // The function raises when the application or gig moved underneath us,
        // which is a conflict rather than a server fault.
        console.error('accept_application failed:', rpcError.message);
        throw new AppError(
          'This application could not be accepted — it may have changed. Reload and retry.',
          409
        );
      }
    } else {
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('applications')
        .update({ status: nextStatus })
        .eq('id', row.id)
        // Re-assert the status we validated against, so two concurrent
        // decisions cannot both succeed.
        .eq('status', row.status)
        .select('id')
        .maybeSingle();

      assertNoDbError(updateError, 'Failed to update application');
      if (!updated) {
        throw new AppError('This application was updated by someone else — reload and retry', 409);
      }
    }

    // Read back through the same projection both paths share, so the response
    // shape does not depend on which branch ran.
    const { data: result, error: readError } = await supabaseAdmin
      .from('applications')
      .select(`*, ${GIG_EMBED}, ${WORKER_EMBED}`)
      .eq('id', row.id)
      .single();

    assertNoDbError(readError, 'Failed to load the updated application');

    // A worker should not have to poll their applications page to discover
    // they were shortlisted or hired. Withdrawals run the other way: the
    // worker made that change, so the employer is the one who needs telling,
    // and there is no notification type for it -- the employer sees it on the
    // gig's applicant list, which they are looking at to decide anyway.
    const TITLES: Record<string, { type: NotificationType; title: string }> = {
      shortlisted: { type: 'application_shortlisted', title: 'You were shortlisted' },
      accepted: { type: 'application_accepted', title: 'You got the gig' },
      rejected: { type: 'application_rejected', title: 'Application not successful' },
    };

    const announcement = TITLES[nextStatus];
    if (announcement) {
      notify({
        userId: row.worker_id,
        type: announcement.type,
        title: announcement.title,
        body: row.gig.title,
        data: { gig_id: row.gig.id, application_id: row.id },
      });
    }

    res.json({ data: result });
  })
);
