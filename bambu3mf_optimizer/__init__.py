"""Bambu Studio .3mf optimiser: maximum quality + stability for bed-slingers (A1)."""

__version__ = "0.1.0"

from .optimizer import OptimizerError, Result, process_file  # noqa: E402

__all__ = ["OptimizerError", "Result", "process_file", "__version__"]
