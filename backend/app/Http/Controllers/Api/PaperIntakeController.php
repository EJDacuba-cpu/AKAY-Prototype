<?php

namespace App\Http\Controllers\Api;

use App\Exceptions\PaperIntakeStorageUnavailableException;
use App\Http\Controllers\Controller;
use App\Models\PaperIntake;
use App\Models\PaperIntakePage;
use App\Services\AuditLogger;
use App\Services\PaperIntakeService;
use App\Services\PaperIntakeStorage;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class PaperIntakeController extends Controller
{
    public function __construct(
        private readonly PaperIntakeService $intakes,
        private readonly PaperIntakeStorage $storage
    ) {}

    public function index(Request $request)
    {
        $result = $this->intakes->list($request->user(), $request->only([
            'tab',
            'search',
            'visit_from',
            'visit_to',
            'captured_by',
            'has_paper_dispensing',
            'per_page',
        ]));

        return response()->json(['data' => $result]);
    }

    public function summary(Request $request)
    {
        $data = $request->validate([
            'from' => ['nullable', 'date_format:Y-m-d'],
            'to' => ['nullable', 'date_format:Y-m-d'],
        ]);

        return response()->json([
            'data' => $this->intakes->summary($request->user(), $data['from'] ?? null, $data['to'] ?? null),
        ]);
    }

    public function store(Request $request, AuditLogger $auditLogger)
    {
        $data = $request->validate([
            'patient_id' => ['required', 'integer', 'min:1'],
            'visit_date' => ['nullable', 'date_format:Y-m-d'],
            'rhu_visit_id' => ['nullable', 'integer', 'min:1'],
            'referral_id' => ['nullable', 'integer', 'min:1'],
            'attending_provider_id' => ['nullable', 'integer', 'min:1'],
            'attending_provider_name' => ['nullable', 'string', 'max:150'],
            'has_paper_dispensing' => ['sometimes', 'boolean'],
            'capture_note' => ['nullable', 'string', 'max:200'],
        ]);

        $intake = $this->intakes->create($request->user(), $data, $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($intake, $request->user()),
        ], 201);
    }

    public function show(Request $request, string $paperIntake)
    {
        $intake = PaperIntake::query()
            ->with($this->intakes->detailRelations())
            ->findOrFail($paperIntake);

        $this->intakes->authorizeView($request->user(), $intake);

        return response()->json([
            'data' => $this->intakes->present($intake, $request->user()),
        ]);
    }

    public function storePage(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);

        $maxFileKb = (int) config('paper_intakes.max_file_kb', 10240);
        $maxThumbKb = (int) config('paper_intakes.max_thumb_kb', 1024);

        $validated = $request->validate([
            'photo' => ['required', 'file', 'image', 'mimes:jpeg,jpg,png,webp', "max:{$maxFileKb}"],
            'thumb' => ['nullable', 'file', 'image', 'mimes:jpeg,jpg,png,webp', "max:{$maxThumbKb}"],
            'label' => ['nullable', 'string', 'max:50'],
            'rotation' => ['nullable', 'integer', Rule::in(PaperIntakePage::ALLOWED_ROTATIONS)],
            'width' => ['nullable', 'integer', 'min:1', 'max:20000'],
            'height' => ['nullable', 'integer', 'min:1', 'max:20000'],
        ]);

        try {
            $page = $this->intakes->uploadPage(
                $request->user(),
                $intake,
                $request->file('photo'),
                $request->file('thumb'),
                $validated,
                $request,
                $auditLogger
            );
        } catch (PaperIntakeStorageUnavailableException $exception) {
            return response()->json([
                'message' => $exception->getMessage(),
                'code' => $exception->errorCode,
            ], 503);
        }

        return response()->json([
            'data' => [
                'id' => $page->id,
                'page_order' => (int) $page->page_order,
                'label' => $page->label,
                'rotation' => (int) $page->rotation,
                'original_name' => $page->original_name,
                'mime_type' => $page->mime_type,
                'size' => (int) $page->size,
                'width' => $page->width,
                'height' => $page->height,
                'has_thumb' => filled($page->thumb_path),
                'uploaded_at' => $page->uploaded_at?->toISOString(),
            ],
        ], 201);
    }

    public function showPage(Request $request, string $paperIntake, string $pageId, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);
        $this->intakes->authorizeView($request->user(), $intake);

        $page = PaperIntakePage::query()
            ->where('paper_intake_id', $intake->id)
            ->whereNull('removed_at')
            ->findOrFail($pageId);

        $variant = strtolower((string) $request->query('variant', 'full'));
        $useThumb = $variant === 'thumb' && filled($page->thumb_path);
        $path = $useThumb ? (string) $page->thumb_path : (string) $page->path;

        if (! $useThumb) {
            $auditLogger->log(
                $request,
                'paper_intake_page_viewed',
                'paper_intakes',
                "Viewed page {$page->id} of paper intake {$intake->id}."
            );
        }

        try {
            return $this->storage->streamObject(
                $page->disk,
                $path,
                $page->original_name ?: "page-{$page->page_order}.jpg",
                $page->mime_type ?: 'image/jpeg'
            );
        } catch (PaperIntakeStorageUnavailableException $exception) {
            return response()->json([
                'message' => $exception->getMessage(),
                'code' => $exception->errorCode,
            ], 503);
        }
    }

    public function updatePages(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);

        $validated = $request->validate([
            'pages' => ['required', 'array', 'min:1', 'max:20'],
            'pages.*.id' => ['required', 'uuid'],
            'pages.*.page_order' => ['sometimes', 'integer', 'min:1', 'max:50'],
            'pages.*.label' => ['nullable', 'string', 'max:50'],
            'pages.*.rotation' => ['sometimes', 'integer', Rule::in(PaperIntakePage::ALLOWED_ROTATIONS)],
        ]);

        $updated = $this->intakes->updatePages($request->user(), $intake, $validated['pages'], $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($updated, $request->user()),
        ]);
    }

    public function destroyPage(Request $request, string $paperIntake, string $pageId, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);
        $page = PaperIntakePage::query()
            ->where('paper_intake_id', $intake->id)
            ->findOrFail($pageId);

        $updated = $this->intakes->removePage($request->user(), $intake, $page, $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($updated, $request->user()),
        ]);
    }

    public function startEncoding(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);

        $validated = $request->validate([
            'follow_up_task_ids' => ['sometimes', 'array', 'max:20'],
            'follow_up_task_ids.*' => ['integer', 'distinct', 'min:1'],
            'monitoring_ids' => ['sometimes', 'array', 'max:20'],
            'monitoring_ids.*' => ['integer', 'distinct', 'min:1'],
            'start_condition_ids' => ['sometimes', 'array', 'max:20'],
            'start_condition_ids.*' => ['integer', 'distinct', 'min:1'],
        ]);

        $result = $this->intakes->startEncoding($request->user(), $intake, $validated, $request, $auditLogger);

        return response()->json(['data' => $result]);
    }

    public function flagRecapture(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);

        $validated = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:300'],
        ]);

        $updated = $this->intakes->flagRecapture($request->user(), $intake, $validated['reason'], $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($updated, $request->user()),
        ]);
    }

    public function resolveRecapture(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);
        $updated = $this->intakes->resolveRecapture($request->user(), $intake, $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($updated, $request->user()),
        ]);
    }

    public function void(Request $request, string $paperIntake, AuditLogger $auditLogger)
    {
        $intake = PaperIntake::query()->findOrFail($paperIntake);

        $validated = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:300'],
        ]);

        $updated = $this->intakes->void($request->user(), $intake, $validated['reason'], $request, $auditLogger);

        return response()->json([
            'data' => $this->intakes->present($updated, $request->user()),
        ]);
    }
}
