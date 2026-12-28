import hashlib
import os
import secrets


class Settings:
    def __init__(self) -> None:
        self.database_url: str = os.environ.get("DATABASE_URL", "").strip()
        self.sqlite_path: str = os.environ.get(
            "SQLITE_PATH", "/tmp/zerocost_oj_local.db"
        ).strip()
        self.ops_token: str = os.environ.get("OPS_TOKEN", "admin-change-me").strip()
        raw_secret = os.environ.get("SECRET_KEY", "").strip()
        if not raw_secret:
            # Derive deterministic secret from OPS_TOKEN if SECRET_KEY isn't set so tokens survive Render restarts
            raw_secret = hashlib.sha256(
                f"zerocost-oj-secret::{self.ops_token}".encode("utf-8")
            ).hexdigest()
        self.secret_key: str = raw_secret
        self.judge_concurrency: int = max(
            1, int(os.environ.get("JUDGE_CONCURRENCY", "1"))
        )
        self.tc_cache_dir: str = os.environ.get(
            "TC_CACHE_DIR", "/tmp/oj_tc_cache"
        ).strip()
        self.tc_cache_max_mb: int = max(
            16, int(os.environ.get("TC_CACHE_MAX_MB", "64"))
        )
        self.compile_timeout_sec: float = float(
            os.environ.get("COMPILE_TIMEOUT_SEC", "12.0")
        )
        self.max_source_bytes: int = int(
            os.environ.get("MAX_SOURCE_BYTES", "65536")
        )
        self.cors_origins: str = os.environ.get("CORS_ORIGINS", "*").strip()
        self.instance_id: str = secrets.token_hex(4)

    @property
    def is_postgres(self) -> bool:
        return self.database_url.startswith(
            "postgres://"
        ) or self.database_url.startswith("postgresql://")


settings = Settings()
