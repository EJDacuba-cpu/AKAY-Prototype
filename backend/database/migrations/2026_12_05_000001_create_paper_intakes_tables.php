<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Paper consultation intakes ("Snap Paper Form, Encode Later").
 *
 * Additive schema only: existing health_record_drafts, health_records, and
 * rhu_visit_queue_entries tables are untouched so SQLite/PostgreSQL partial
 * unique indexes stay intact.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('paper_intakes', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignId('patient_id')->constrained()->restrictOnDelete();
            $table->foreignId('barangay_health_center_id')->nullable()->constrained()->restrictOnDelete();
            $table->foreignId('rural_health_unit_id')->nullable()->constrained()->restrictOnDelete();
            $table->foreignId('rhu_visit_id')->nullable()->constrained('rhu_visit_queue_entries')->nullOnDelete();
            $table->foreignId('referral_id')->nullable()->constrained()->nullOnDelete();
            $table->uuid('consultation_uuid')->unique();
            $table->foreignId('health_record_draft_id')->nullable()->constrained('health_record_drafts')->nullOnDelete();
            $table->foreignId('health_record_id')->nullable()->constrained('health_records')->nullOnDelete();
            $table->date('visit_date');
            $table->foreignId('attending_provider_id')->nullable()->constrained('users')->nullOnDelete();
            $table->string('attending_provider_name', 150)->nullable();
            $table->boolean('has_paper_dispensing')->default(false);
            $table->string('capture_note', 200)->nullable();
            $table->string('status', 30)->default('captured');
            $table->string('flag_reason', 300)->nullable();
            $table->foreignId('flagged_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('flagged_at')->nullable();
            $table->string('void_reason', 300)->nullable();
            $table->foreignId('voided_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('voided_at')->nullable();
            $table->foreignId('captured_by')->constrained('users')->restrictOnDelete();
            $table->timestamp('captured_at');
            $table->foreignId('encoded_by')->nullable()->constrained('users')->nullOnDelete();
            $table->timestamp('encoded_at')->nullable();
            $table->unsignedInteger('version')->default(1);
            $table->timestamps();

            $table->index(['barangay_health_center_id', 'status', 'visit_date'], 'paper_intakes_bhc_status_visit_idx');
            $table->index(['rural_health_unit_id', 'status', 'visit_date'], 'paper_intakes_rhu_status_visit_idx');
            $table->index(['patient_id', 'status'], 'paper_intakes_patient_status_idx');
            $table->index('health_record_draft_id', 'paper_intakes_draft_idx');
            $table->index('health_record_id', 'paper_intakes_record_idx');
        });

        Schema::create('paper_intake_pages', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('paper_intake_id');
            $table->foreign('paper_intake_id')->references('id')->on('paper_intakes')->cascadeOnDelete();
            $table->unsignedSmallInteger('page_order')->default(1);
            $table->string('label', 50)->nullable();
            $table->unsignedSmallInteger('rotation')->default(0);
            $table->string('disk', 40);
            $table->string('path')->unique();
            $table->string('thumb_path')->nullable()->unique();
            $table->string('original_name', 180);
            $table->string('mime_type', 100);
            $table->unsignedInteger('size');
            $table->unsignedInteger('width')->nullable();
            $table->unsignedInteger('height')->nullable();
            $table->foreignId('uploaded_by')->constrained('users')->restrictOnDelete();
            $table->timestamp('uploaded_at')->nullable();
            $table->timestamp('removed_at')->nullable();
            $table->timestamp('purged_at')->nullable();
            $table->timestamps();

            $table->index(['paper_intake_id', 'removed_at', 'page_order'], 'paper_intake_pages_active_order_idx');
            $table->index(['removed_at', 'purged_at'], 'paper_intake_pages_prune_idx');
        });

        if (DB::getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE public.paper_intakes ENABLE ROW LEVEL SECURITY');
            DB::statement('ALTER TABLE public.paper_intake_pages ENABLE ROW LEVEL SECURITY');
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('paper_intake_pages');
        Schema::dropIfExists('paper_intakes');
    }
};
