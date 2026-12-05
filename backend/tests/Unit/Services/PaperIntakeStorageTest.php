<?php

namespace Tests\Unit\Services;

use App\Exceptions\PaperIntakeStorageUnavailableException;
use App\Services\PaperIntakeStorage;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class PaperIntakeStorageTest extends TestCase
{
    public function test_rejects_local_and_public_disks(): void
    {
        Config::set('paper_intakes.disk', 'local');
        $storage = app(PaperIntakeStorage::class);

        $this->expectException(PaperIntakeStorageUnavailableException::class);
        $storage->assertConfigured();
    }

    public function test_rejects_public_disk_explicitly(): void
    {
        Config::set('paper_intakes.disk', 'public');
        $storage = app(PaperIntakeStorage::class);

        $this->expectException(PaperIntakeStorageUnavailableException::class);
        $storage->assertConfigured();
    }

    public function test_rejects_incomplete_s3_credentials(): void
    {
        Config::set('paper_intakes.disk', 's3');
        Config::set('filesystems.disks.s3', [
            'driver' => 's3',
            'key' => '',
            'secret' => '',
            'region' => 'ap-southeast-1',
            'bucket' => 'akay-paper-intakes-dev',
            'endpoint' => 'https://proj.storage.supabase.co/storage/v1/s3',
            'use_path_style_endpoint' => true,
            'visibility' => 'private',
        ]);

        $storage = app(PaperIntakeStorage::class);

        $this->expectException(PaperIntakeStorageUnavailableException::class);
        $storage->assertConfigured();
    }

    public function test_rejects_non_https_endpoint_and_public_url(): void
    {
        Config::set('paper_intakes.disk', 's3');
        Config::set('filesystems.disks.s3', [
            'driver' => 's3',
            'key' => 'test-key',
            'secret' => 'test-secret',
            'region' => 'ap-southeast-1',
            'bucket' => 'akay-paper-intakes-dev',
            'endpoint' => 'http://proj.storage.supabase.co/storage/v1/s3',
            'use_path_style_endpoint' => true,
            'visibility' => 'private',
        ]);

        $storage = app(PaperIntakeStorage::class);

        $this->expectException(PaperIntakeStorageUnavailableException::class);
        $storage->assertConfigured();
    }

    public function test_accepts_private_supabase_s3_configuration(): void
    {
        Config::set('paper_intakes.disk', 's3');
        Config::set('filesystems.disks.s3', [
            'driver' => 's3',
            'key' => 'sb-key',
            'secret' => 'sb-secret',
            'region' => 'ap-southeast-1',
            'bucket' => 'akay-paper-intakes-dev',
            'url' => null,
            'endpoint' => 'https://demo.storage.supabase.co/storage/v1/s3',
            'use_path_style_endpoint' => true,
            'request_checksum_calculation' => 'when_required',
            'response_checksum_validation' => 'when_required',
            'visibility' => 'private',
        ]);

        $storage = app(PaperIntakeStorage::class);
        $this->assertSame('s3', $storage->assertConfigured());
    }

    public function test_stores_and_deletes_photo_and_thumb_on_fake_s3_disk(): void
    {
        Storage::fake('s3');
        Config::set('paper_intakes.disk', 's3');

        $png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', true);
        $storage = app(PaperIntakeStorage::class);
        $photo = UploadedFile::fake()->createWithContent('itr-front.png', $png);
        $thumb = UploadedFile::fake()->createWithContent('itr-front-thumb.png', $png);

        $stored = $storage->storePage('bhc_1', 'intake-uuid', 'page-uuid', $photo, $thumb);

        $this->assertSame('s3', $stored['disk']);
        $this->assertStringStartsWith('paper-intakes/bhc_1/intake-uuid/', $stored['path']);
        $this->assertNotNull($stored['thumb_path']);
        Storage::disk('s3')->assertExists($stored['path']);
        Storage::disk('s3')->assertExists($stored['thumb_path']);

        $storage->deleteObject('s3', $stored['path']);
        $storage->deleteObject('s3', $stored['thumb_path']);
        Storage::disk('s3')->assertMissing($stored['path']);
        Storage::disk('s3')->assertMissing($stored['thumb_path']);
    }
}
