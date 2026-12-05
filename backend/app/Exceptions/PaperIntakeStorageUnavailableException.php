<?php

namespace App\Exceptions;

use RuntimeException;
use Throwable;

class PaperIntakeStorageUnavailableException extends RuntimeException
{
    public function __construct(
        string $message = 'Paper photo storage is currently unavailable. Please contact an administrator or try again shortly.',
        public readonly string $errorCode = 'PAPER_STORAGE_UNAVAILABLE',
        ?Throwable $previous = null
    ) {
        parent::__construct($message, 0, $previous);
    }
}
