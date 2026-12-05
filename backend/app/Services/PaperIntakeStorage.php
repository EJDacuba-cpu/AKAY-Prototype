<?php

namespace App\Services;

use App\Exceptions\PaperIntakeStorageUnavailableException;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Throwable;

/**
 * Private S3-compatible object storage adapter for paper consultation photos.
 *
 * Supports Supabase Storage S3, Cloudflare R2, and AWS S3 via Laravel's private
 * `s3` disk. Local and public disks are strictly refused outside Laravel's
 * testing `Storage::fake()` sandbox so clinical photos can never silently fall
 * back to Render's ephemeral disk or a public URL.
 */
class PaperIntakeStorage
{
    private const ALLOWED_MIME_EXTENSIONS = [
        'image/jpeg' => 'jpg',
        'image/png' => 'png',
        'image/webp' => 'webp',
    ];

    public function configuredDiskName(): string
    {
        $disk = trim((string) config('paper_intakes.disk', ''));

        if ($disk === '') {
            throw new PaperIntakeStorageUnavailableException(
                'Paper photo storage disk is not configured.',
                'PAPER_STORAGE_NOT_CONFIGURED'
            );
        }

        return $disk;
    }

    /**
     * Validates that the selected disk is a private S3-compatible bucket
     * (or an active `Storage::fake()` disk during automated tests).
     */
    public function assertConfigured(?string $diskName = null): string
    {
        $disk = $diskName !== null && trim($diskName) !== ''
            ? trim($diskName)
            : $this->configuredDiskName();

        $settings = config("filesystems.disks.{$disk}");

        if (! is_array($settings)) {
            throw new PaperIntakeStorageUnavailableException(
                'The configured paper photo storage disk does not exist.',
                'PAPER_STORAGE_NOT_CONFIGURED'
            );
        }

        $driver = strtolower((string) ($settings['driver'] ?? ''));

        // Allow Storage::fake('s3') during automated PHPUnit runs.
        if ($this->isFakeTestingDisk($disk, $driver, $settings)) {
            return $disk;
        }

        if ($disk === 'public' || $driver !== 's3') {
            throw new PaperIntakeStorageUnavailableException(
                'Paper photo storage must use a private S3-compatible bucket.',
                'PAPER_STORAGE_INVALID_DISK'
            );
        }

        if (strtolower((string) ($settings['visibility'] ?? 'private')) !== 'private') {
            throw new PaperIntakeStorageUnavailableException(
                'Paper photo storage bucket visibility must be private.',
                'PAPER_STORAGE_NOT_PRIVATE'
            );
        }

        if (filled($settings['url'] ?? null)) {
            throw new PaperIntakeStorageUnavailableException(
                'Paper photo storage must not expose a public URL.',
                'PAPER_STORAGE_PUBLIC_URL_FORBIDDEN'
            );
        }

        foreach (['key', 'secret', 'region', 'bucket'] as $required) {
            if (! filled($settings[$required] ?? null)) {
                throw new PaperIntakeStorageUnavailableException(
                    'Paper photo storage credentials are incomplete. Configure the private bucket settings on the backend first.',
                    'PAPER_STORAGE_NOT_CONFIGURED'
                );
            }
        }

        $endpoint = trim((string) ($settings['endpoint'] ?? ''));
        if ($endpoint !== '') {
            $scheme = strtolower((string) parse_url($endpoint, PHP_URL_SCHEME));
            if ($scheme !== 'https') {
                throw new PaperIntakeStorageUnavailableException(
                    'Paper photo storage endpoint must use HTTPS.',
                    'PAPER_STORAGE_INSECURE_ENDPOINT'
                );
            }
        }

        return $disk;
    }

    /**
     * Stores one paper page photo (and optional client-generated thumbnail)
     * using ACL-free private writes compatible with Supabase S3, R2, and AWS.
     *
     * @return array{disk: string, path: string, thumb_path: ?string, mime_type: string, size: int}
     */
    public function storePage(
        string $facilityScope,
        string $intakeId,
        string $pageId,
        UploadedFile $photo,
        ?UploadedFile $thumb = null
    ): array {
        $disk = $this->assertConfigured();
        $mime = strtolower((string) ($photo->getMimeType() ?: $photo->getClientMimeType()));
        $extension = self::ALLOWED_MIME_EXTENSIONS[$mime] ?? null;

        if ($extension === null) {
            throw new PaperIntakeStorageUnavailableException(
                'Unsupported image format. Only JPEG, PNG, and WebP photos are allowed.',
                'PAPER_STORAGE_INVALID_MIME'
            );
        }

        $safeScope = preg_replace('/[^a-z0-9_-]/i', '', $facilityScope) ?: 'facility';
        $prefix = "paper-intakes/{$safeScope}/{$intakeId}";
        $path = "{$prefix}/{$pageId}.{$extension}";
        $thumbPath = null;

        $filesystem = $this->filesystem($disk);

        try {
            $contents = file_get_contents($photo->getRealPath());
            if ($contents === false) {
                throw new \RuntimeException('Failed to read uploaded photo stream.');
            }

            // ACL-free write: omits public/private ACL headers so Supabase S3,
            // Cloudflare R2, and AWS Bucket Owner Enforced buckets succeed.
            $written = $filesystem->put($path, $contents, ['ContentType' => $mime]);
            if ($written === false) {
                throw new \RuntimeException('Object storage rejected the photo write.');
            }

            if ($thumb !== null) {
                $thumbMime = strtolower((string) ($thumb->getMimeType() ?: $thumb->getClientMimeType()));
                $thumbExt = self::ALLOWED_MIME_EXTENSIONS[$thumbMime] ?? 'jpg';
                $thumbContents = file_get_contents($thumb->getRealPath());
                if ($thumbContents !== false) {
                    $candidateThumbPath = "{$prefix}/{$pageId}_thumb.{$thumbExt}";
                    $thumbWritten = $filesystem->put($candidateThumbPath, $thumbContents, ['ContentType' => $thumbMime]);
                    if ($thumbWritten !== false) {
                        $thumbPath = $candidateThumbPath;
                    }
                }
            }
        } catch (PaperIntakeStorageUnavailableException $exception) {
            throw $exception;
        } catch (Throwable $exception) {
            $this->deleteQuietly($disk, $path);
            if ($thumbPath !== null) {
                $this->deleteQuietly($disk, $thumbPath);
            }

            Log::error('Paper intake photo upload failed.', [
                'disk' => $disk,
                'intake_id' => $intakeId,
                'page_id' => $pageId,
                'exception_type' => $exception::class,
            ]);

            throw new PaperIntakeStorageUnavailableException(
                'Unable to store this photo right now. Please try again shortly.',
                'PAPER_STORAGE_UPLOAD_FAILED',
                $exception
            );
        }

        return [
            'disk' => $disk,
            'path' => $path,
            'thumb_path' => $thumbPath,
            'mime_type' => $mime,
            'size' => (int) ($photo->getSize() ?: strlen($contents)),
        ];
    }

    public function streamObject(
        string $disk,
        string $path,
        string $downloadName,
        string $mimeType
    ): StreamedResponse {
        $resolvedDisk = $this->assertConfigured($disk);
        $filesystem = $this->filesystem($resolvedDisk);

        try {
            if (! $filesystem->exists($path)) {
                abort(404, 'This paper consultation photo is no longer available.');
            }

            $safeName = Str::of($downloadName)
                ->replace(['"', '\\', "\r", "\n"], '')
                ->trim()
                ->limit(120, '')
                ->value() ?: 'paper-page.jpg';

            return Storage::disk($resolvedDisk)->response($path, $safeName, [
                'Content-Type' => $mimeType,
                'Content-Disposition' => 'inline; filename="'.$safeName.'"',
                'Cache-Control' => 'private, no-store, max-age=0',
                'X-Content-Type-Options' => 'nosniff',
            ]);
        } catch (PaperIntakeStorageUnavailableException $exception) {
            throw $exception;
        } catch (\Symfony\Component\HttpKernel\Exception\HttpException $exception) {
            throw $exception;
        } catch (Throwable $exception) {
            Log::error('Paper intake photo retrieval failed.', [
                'disk' => $resolvedDisk,
                'exception_type' => $exception::class,
            ]);

            throw new PaperIntakeStorageUnavailableException(
                'Unable to load this paper photo right now. Please try again shortly.',
                'PAPER_STORAGE_READ_FAILED',
                $exception
            );
        }
    }

    public function deleteObject(string $disk, string $path): void
    {
        $resolvedDisk = $this->assertConfigured($disk);
        $filesystem = $this->filesystem($resolvedDisk);

        if ($filesystem->exists($path)) {
            $filesystem->delete($path);
        }
    }

    public function deleteQuietly(string $disk, ?string $path): void
    {
        if (! filled($path)) {
            return;
        }

        try {
            $this->deleteObject($disk, (string) $path);
        } catch (Throwable $exception) {
            Log::warning('Cleanup of paper intake storage object failed.', [
                'disk' => $disk,
                'exception_type' => $exception::class,
            ]);
        }
    }

    private function filesystem(string $disk): Filesystem
    {
        return Storage::disk($disk);
    }

    private function isFakeTestingDisk(string $disk, string $driver, array $settings): bool
    {
        if (! app()->environment('testing')) {
            return false;
        }

        if ($driver === 'local') {
            $root = str_replace('\\', '/', (string) ($settings['root'] ?? ''));

            return str_contains($root, '/framework/testing/disks/');
        }

        // Laravel's Storage::fake('s3') swaps the disk instance on the manager
        // without mutating config("filesystems.disks.s3"). Only an active fake
        // resolves an s3-configured disk to a LocalFilesystemAdapter inside
        // storage/framework/testing/disks/.
        try {
            $resolved = Storage::disk($disk);
            if ($resolved instanceof \Illuminate\Filesystem\LocalFilesystemAdapter) {
                $root = str_replace('\\', '/', (string) $resolved->path(''));
                if (str_contains($root, '/framework/testing/disks/')) {
                    return true;
                }
            }
        } catch (Throwable) {
            return false;
        }

        return false;
    }
}
