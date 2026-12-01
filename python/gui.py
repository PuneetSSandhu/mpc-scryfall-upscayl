import tkinter as tk
from tkinter import ttk, filedialog, messagebox
from pathlib import Path
import json
import subprocess
import threading
import queue
import os
import sys
from PIL import Image, ImageTk
from debug_config import DEBUG

# --------------------------------------------------
# CONFIGURATION
# --------------------------------------------------

def get_config_path():
    if os.name == "nt":
        config_root = Path(
            os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming"
        )
    elif sys.platform == "darwin":
        config_root = Path.home() / "Library" / "Application Support"
    else:
        config_root = Path(
            os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
        )
    return config_root / "MPC Scryfall Upscayl" / "config.json"


CONFIG_PATH = get_config_path()
BASE_DIR = Path(__file__).parent.resolve()
PROJECT_ROOT = BASE_DIR.parent
PROCESSOR = BASE_DIR / "scryfall_formatter.py"
CARDS_FILE = BASE_DIR / "cards.txt"


def get_default_python_executable():
    if sys.prefix != sys.base_prefix:
        return Path(sys.executable)

    venv_python = PROJECT_ROOT / ".venv312" / (
        "Scripts/python.exe" if os.name == "nt" else "bin/python"
    )
    return venv_python if venv_python.is_file() else Path(sys.executable)


PYTHON_EXECUTABLE = get_default_python_executable()

OUTPUT_DIRS = {
    "Formatted": BASE_DIR / "formatted",
    "Upscaled cards": BASE_DIR / "upscayld" / "upscaled",
    "Cache": BASE_DIR / "imgcache",
}


def validate_path_config(config):
    if not isinstance(config, dict):
        raise ValueError("The setup configuration must contain a JSON object.")

    required_paths = {
        "python_executable": "Python executable",
        "processor_script": "Scryfall formatter script",
        "working_directory": "Working directory",
    }
    validated = {}
    for key, label in required_paths.items():
        value = config.get(key)
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"Choose a valid path for {label}.")
        path = Path(value).expanduser()
        validated[key] = (
            path.absolute() if key == "python_executable" else path.resolve()
        )

    if not validated["python_executable"].is_file():
        raise ValueError(
            f"Python executable not found:\n{validated['python_executable']}"
        )
    if not validated["processor_script"].is_file():
        raise ValueError(
            f"Scryfall formatter script not found:\n{validated['processor_script']}"
        )
    if not validated["working_directory"].is_dir():
        raise ValueError(
            f"Working directory not found:\n{validated['working_directory']}"
        )

    return {key: str(path) for key, path in validated.items()}


def save_path_config(config):
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = CONFIG_PATH.with_suffix(".tmp")
    temporary_path.write_text(json.dumps(config, indent=2), encoding="utf-8")
    temporary_path.replace(CONFIG_PATH)


def load_path_config():
    try:
        config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"Could not read setup configuration:\n{error}") from error

    migrated = False
    if isinstance(config, dict):
        stored_processor = config.get("processor_script")
        if isinstance(stored_processor, str):
            old_processor = Path(stored_processor).expanduser()
            if (
                old_processor.resolve() == PROJECT_ROOT / "scryfall_formatter.py"
                and not old_processor.is_file()
                and PROCESSOR.is_file()
            ):
                config["processor_script"] = str(PROCESSOR)
                migrated = True

        stored_working_directory = config.get("working_directory")
        if isinstance(stored_working_directory, str):
            old_working_directory = Path(stored_working_directory).expanduser()
            if (
                old_working_directory.resolve() == PROJECT_ROOT
                and not (PROJECT_ROOT / "cards.txt").is_file()
                and CARDS_FILE.is_file()
            ):
                config["working_directory"] = str(BASE_DIR)
                migrated = True

    if migrated:
        save_path_config(config)

    return validate_path_config(config)


def apply_path_config(config):
    global BASE_DIR, PROCESSOR, CARDS_FILE, PYTHON_EXECUTABLE, OUTPUT_DIRS

    config = validate_path_config(config)
    BASE_DIR = Path(config["working_directory"])
    PROCESSOR = Path(config["processor_script"])
    CARDS_FILE = BASE_DIR / "cards.txt"
    PYTHON_EXECUTABLE = Path(config["python_executable"])
    OUTPUT_DIRS = {
        "Formatted": BASE_DIR / "formatted",
        "Upscaled cards": BASE_DIR / "upscayld" / "upscaled",
        "Cache": BASE_DIR / "imgcache",
    }


# --------------------------------------------------
# APPLICATION
# --------------------------------------------------


class SetupWizard(tk.Toplevel):
    def __init__(self, master):
        super().__init__(master)
        self.saved_config = None
        self.title("First-time setup")
        self.geometry("760x330")
        self.minsize(700, 300)
        self.protocol("WM_DELETE_WINDOW", self.cancel)
        self.grab_set()

        self.python_path = tk.StringVar(value=str(PYTHON_EXECUTABLE))
        self.processor_path = tk.StringVar(value=str(PROCESSOR))
        self.working_directory = tk.StringVar(value=str(BASE_DIR))

        content = ttk.Frame(self, padding=20)
        content.pack(fill="both", expand=True)
        ttk.Label(
            content,
            text="Set up the card processor",
            font=("Arial", 18, "bold"),
        ).grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 8))
        ttk.Label(
            content,
            text=(
                "Choose the Python executable, formatter script, and working folder. "
                "The folder should contain cards.txt; formatted images, cache, and "
                "upscaled output are stored there."
            ),
            wraplength=700,
            justify="left",
        ).grid(row=1, column=0, columnspan=3, sticky="w", pady=(0, 16))

        self.add_path_row(
            content,
            2,
            "Python executable",
            self.python_path,
            self.browse_python,
        )
        self.add_path_row(
            content,
            3,
            "Formatter script",
            self.processor_path,
            self.browse_processor,
        )
        self.add_path_row(
            content,
            4,
            "Working folder",
            self.working_directory,
            self.browse_working_directory,
        )
        content.columnconfigure(1, weight=1)

        buttons = ttk.Frame(content)
        buttons.grid(row=5, column=0, columnspan=3, sticky="e", pady=(20, 0))
        ttk.Button(buttons, text="Cancel", command=self.cancel).pack(
            side="right", padx=(8, 0)
        )
        ttk.Button(
            buttons,
            text="Save and continue",
            command=self.save,
        ).pack(side="right")

    @staticmethod
    def add_path_row(parent, row, label, variable, browse_command):
        ttk.Label(parent, text=label).grid(row=row, column=0, sticky="w", pady=5)
        ttk.Entry(parent, textvariable=variable).grid(
            row=row, column=1, sticky="ew", padx=10, pady=5
        )
        ttk.Button(parent, text="Browse...", command=browse_command).grid(
            row=row, column=2, pady=5
        )

    def browse_python(self):
        filename = filedialog.askopenfilename(
            parent=self,
            title="Select Python executable",
            initialdir=str(Path(self.python_path.get()).expanduser().parent),
            filetypes=[("Executables", "*.exe"), ("All files", "*.*")],
        )
        if filename:
            self.python_path.set(filename)

    def browse_processor(self):
        filename = filedialog.askopenfilename(
            parent=self,
            title="Select scryfall_formatter.py",
            initialdir=str(Path(self.processor_path.get()).expanduser().parent),
            filetypes=[("Python files", "*.py"), ("All files", "*.*")],
        )
        if filename:
            self.processor_path.set(filename)

    def browse_working_directory(self):
        directory = filedialog.askdirectory(
            parent=self,
            title="Select card processor working folder",
            initialdir=self.working_directory.get(),
        )
        if directory:
            self.working_directory.set(directory)

    def save(self):
        config = {
            "python_executable": self.python_path.get().strip(),
            "processor_script": self.processor_path.get().strip(),
            "working_directory": self.working_directory.get().strip(),
        }
        try:
            config = validate_path_config(config)
            save_path_config(config)
        except (OSError, ValueError) as error:
            messagebox.showerror("Setup could not be saved", str(error), parent=self)
            return

        self.saved_config = config
        self.destroy()

    def cancel(self):
        self.destroy()


class MTGProcessorGUI:

    def __init__(self, root):
        self.root = root
        self.root.title("MTG Card Processor")
        self.root.geometry("1080x760")
        self.root.minsize(880, 640)
        self.root.configure(background="#1d222a")

        self.process = None
        self.running = False
        self.log_queue = queue.Queue()
        self.generated_files = []
        self.gallery_window = None
        self.gallery_photos = []

        self.setup_style()
        self.build_ui()
        self.load_cards()

        self.root.after(100, self.process_log_queue)

    # --------------------------------------------------
    # STYLE
    # --------------------------------------------------

    def setup_style(self):
        style = ttk.Style()
        style.theme_use("clam")

        style.configure("TFrame", background="#1d222a")
        style.configure("Panel.TFrame", background="#272e38")
        style.configure(
            "TLabel", background="#1d222a", foreground="#edf1f7", font=("Arial", 10)
        )
        style.configure(
            "Panel.TLabel", background="#272e38", foreground="#edf1f7"
        )
        style.configure(
            "Muted.TLabel", background="#1d222a", foreground="#aab4c2"
        )
        style.configure(
            "PanelMuted.TLabel", background="#272e38", foreground="#aab4c2"
        )
        style.configure(
            "Header.TLabel", font=("Arial", 22, "bold"), foreground="#ffffff"
        )
        style.configure(
            "Section.TLabel",
            background="#272e38",
            foreground="#ffffff",
            font=("Arial", 13, "bold"),
        )
        style.configure(
            "RootSection.TLabel",
            background="#1d222a",
            foreground="#ffffff",
            font=("Arial", 13, "bold"),
        )
        style.configure(
            "TButton",
            background="#394351",
            foreground="#edf1f7",
            padding=(11, 8),
            borderwidth=0,
            font=("Arial", 10),
        )
        style.map(
            "TButton",
            background=[("disabled", "#303741"), ("active", "#4a5666")],
            foreground=[("disabled", "#818b98")],
        )
        style.configure(
            "Accent.TButton",
            background="#477be0",
            foreground="#ffffff",
            padding=(12, 9),
            borderwidth=0,
            font=("Arial", 10, "bold"),
        )
        style.map(
            "Accent.TButton",
            background=[("disabled", "#374966"), ("active", "#5a8bf0")],
        )
        style.configure(
            "Stop.TButton",
            background="#713b43",
            foreground="#ffffff",
            padding=(12, 9),
            borderwidth=0,
        )
        style.map("Stop.TButton", background=[("active", "#914a55")])
        style.configure(
            "TProgressbar",
            background="#6f9cff",
            troughcolor="#171b21",
            bordercolor="#171b21",
            thickness=12,
        )
        style.configure("TPanedwindow", background="#1d222a")

    # --------------------------------------------------
    # UI
    # --------------------------------------------------

    def build_ui(self):
        main = ttk.Frame(self.root, padding=20)
        main.pack(fill="both", expand=True)

        header = ttk.Frame(main)
        header.pack(fill="x", pady=(0, 18))
        ttk.Label(header, text="MTG Card Processor", style="Header.TLabel").pack(
            side="left"
        )
        ttk.Label(
            header,
            text="Prepare card images for printing",
            style="Muted.TLabel",
        ).pack(side="right", anchor="s", pady=(0, 4))

        content = ttk.PanedWindow(main, orient="horizontal")
        content.pack(fill="both", expand=True)

        left = ttk.Frame(content, padding=16, style="Panel.TFrame")
        content.add(left, weight=3)

        list_header = ttk.Frame(left, style="Panel.TFrame")
        list_header.pack(fill="x", pady=(0, 8))
        ttk.Label(list_header, text="Card list", style="Section.TLabel").pack(
            side="left"
        )
        self.card_count_label = ttk.Label(
            list_header, text="0 cards", style="PanelMuted.TLabel"
        )
        self.card_count_label.pack(side="right")

        ttk.Label(
            left,
            text="Enter one card or Scryfall search per line.",
            style="PanelMuted.TLabel",
        ).pack(anchor="w", pady=(0, 10))

        card_text_frame = ttk.Frame(left, style="Panel.TFrame")
        card_text_frame.pack(fill="both", expand=True)
        card_scrollbar = ttk.Scrollbar(card_text_frame, orient="vertical")
        card_scrollbar.pack(side="right", fill="y")
        self.card_input = tk.Text(
            card_text_frame,
            bg="#171b21",
            fg="#edf1f7",
            insertbackground="#ffffff",
            selectbackground="#477be0",
            font=("Menlo", 11),
            relief="flat",
            wrap="word",
            undo=True,
            yscrollcommand=card_scrollbar.set,
        )
        self.card_input.pack(side="left", fill="both", expand=True)
        card_scrollbar.configure(command=self.card_input.yview)
        self.card_input.bind("<<Modified>>", self.on_cards_modified)

        card_buttons = ttk.Frame(left)
        card_buttons.pack(fill="x", pady=(12, 0))
        self.load_button = ttk.Button(
            card_buttons, text="Load…", command=self.load_card_file
        )
        self.load_button.pack(side="left", padx=(0, 6))
        self.save_button = ttk.Button(
            card_buttons, text="Save list", command=self.save_cards
        )
        self.save_button.pack(side="left", padx=(0, 6))
        self.clear_button = ttk.Button(
            card_buttons, text="Clear", command=self.clear_card_list
        )
        self.clear_button.pack(side="left")

        right = ttk.Frame(content, padding=16, style="Panel.TFrame")
        content.add(right, weight=2)

        ttk.Label(right, text="Processing", style="Section.TLabel").pack(
            anchor="w", pady=(0, 12)
        )
        self.status_label = ttk.Label(
            right, text="Ready", style="Panel.TLabel", font=("Arial", 11, "bold")
        )
        self.status_label.pack(anchor="w", pady=(0, 6))

        self.progress = ttk.Progressbar(right, mode="determinate", maximum=1)
        self.progress.pack(fill="x", pady=(8, 6))
        self.progress_label = ttk.Label(
            right, text="0 / 0 cards", style="PanelMuted.TLabel"
        )
        self.progress_label.pack(anchor="w")

        ttk.Label(right, text="Full-art bleed", style="Section.TLabel").pack(
            anchor="w", pady=(12, 4)
        )
        ttk.Label(
            right,
            text="Mirror edges are applied automatically to full-art cards.",
            style="PanelMuted.TLabel",
        ).pack(anchor="w", pady=(0, 4))

        ttk.Separator(right, orient="horizontal").pack(fill="x", pady=18)

        ttk.Label(right, text="Output folders", style="Section.TLabel").pack(
            anchor="w", pady=(0, 8)
        )
        for name, path in OUTPUT_DIRS.items():
            row = ttk.Frame(right, style="Panel.TFrame")
            row.pack(fill="x", pady=4)
            ttk.Label(row, text=name, style="Panel.TLabel").pack(side="left")
            ttk.Button(
                row, text="Open", command=lambda p=path: self.open_folder(p)
            ).pack(side="right")

        ttk.Separator(right, orient="horizontal").pack(fill="x", pady=18)

        actions = ttk.Frame(right, style="Panel.TFrame")
        actions.pack(fill="x")
        self.start_button = ttk.Button(
            actions,
            text="Start processing",
            command=self.start_processing,
            style="Accent.TButton",
        )
        self.start_button.pack(fill="x", pady=(0, 7))
        self.stop_button = ttk.Button(
            actions,
            text="Stop",
            command=self.stop_processing,
            state="disabled",
            style="Stop.TButton",
        )
        self.stop_button.pack(fill="x")
        self.delete_outputs_button = None
        if DEBUG:
            self.delete_outputs_button = ttk.Button(
                actions,
                text="Delete generated outputs (debug)",
                command=self.delete_generated_outputs,
                style="Stop.TButton",
            )
            self.delete_outputs_button.pack(fill="x", pady=(7, 0))

        log_header = ttk.Frame(main)
        log_header.pack(fill="x", pady=(16, 8))
        ttk.Label(
            log_header, text="Processing log", style="RootSection.TLabel"
        ).pack(side="left")
        ttk.Button(log_header, text="Clear log", command=self.clear_log).pack(
            side="right"
        )

        log_frame = ttk.Frame(main)
        log_frame.pack(fill="both", expand=False)
        log_scrollbar = ttk.Scrollbar(log_frame, orient="vertical")
        log_scrollbar.pack(side="right", fill="y")
        self.console = tk.Text(
            log_frame,
            height=9,
            bg="#171b21",
            fg="#c7d7c7",
            insertbackground="#ffffff",
            font=("Menlo", 9),
            relief="flat",
            state="disabled",
            wrap="word",
            yscrollcommand=log_scrollbar.set,
        )
        self.console.pack(side="left", fill="both", expand=True)
        log_scrollbar.configure(command=self.console.yview)

    # --------------------------------------------------
    # CARD LIST
    # --------------------------------------------------

    def load_cards(self):
        if CARDS_FILE.exists():
            try:
                cards = CARDS_FILE.read_text(encoding="utf-8")
            except OSError as error:
                messagebox.showerror("Could not load card list", str(error))
                return
            self.card_input.insert("1.0", cards)
        self.card_input.edit_modified(False)
        self.update_card_count()

    def load_card_file(self):
        filename = filedialog.askopenfilename(
            initialdir=BASE_DIR,
            filetypes=[("Text files", "*.txt"), ("All files", "*.*")],
        )

        if filename:
            try:
                cards = Path(filename).read_text(encoding="utf-8")
            except OSError as error:
                messagebox.showerror("Could not load list", str(error))
                return

            self.card_input.delete("1.0", "end")
            self.card_input.insert("1.0", cards)
            self.card_input.edit_modified(False)
            self.update_card_count()

    def get_cards(self):
        raw = self.card_input.get("1.0", "end")

        return list(
            dict.fromkeys(
                line.strip() for line in raw.splitlines() if line.strip()
            )
        )

    def save_cards(self):
        cards = self.get_cards()

        try:
            content = "\n".join(cards)
            if cards:
                content += "\n"
            CARDS_FILE.write_text(content, encoding="utf-8")
        except OSError as error:
            messagebox.showerror("Could not save list", str(error))
            return False

        self.log("Card list saved.")
        return True

    def update_card_count(self):
        cards = self.get_cards()
        self.card_count_label.config(
            text=f"{len(cards)} card" if len(cards) == 1 else f"{len(cards)} cards"
        )
        if hasattr(self, "start_button") and not self.running:
            self.start_button.config(state="normal" if cards else "disabled")

    def on_cards_modified(self, _event=None):
        if self.card_input.edit_modified():
            self.card_input.edit_modified(False)
            self.update_card_count()

    def clear_card_list(self):
        self.card_input.delete("1.0", "end")
        self.card_input.edit_modified(False)
        self.update_card_count()

    def clear_log(self):
        self.console.config(state="normal")
        self.console.delete("1.0", "end")
        self.console.config(state="disabled")

    def set_processing_controls(self, processing):
        state = "disabled" if processing else "normal"
        for widget in (
            self.card_input,
            self.load_button,
            self.save_button,
            self.clear_button,
        ):
            widget.config(state=state)

        self.start_button.config(
            state="disabled" if processing or not self.get_cards() else "normal"
        )
        self.stop_button.config(state="normal" if processing else "disabled")
        if self.delete_outputs_button is not None:
            self.delete_outputs_button.config(state=state)

    # --------------------------------------------------
    # PROCESSING
    # --------------------------------------------------

    def start_processing(self):

        if self.running:
            return

        if not PROCESSOR.exists():
            messagebox.showerror("Missing Processor", f"Could not find:\n{PROCESSOR}")
            return

        cards = self.get_cards()

        if not cards:
            messagebox.showwarning("No Cards", "Enter at least one card name.")
            return

        if not self.save_cards():
            return

        self.generated_files.clear()
        self.running = True
        self.progress["value"] = 0
        self.progress["maximum"] = len(cards)

        self.progress_label.config(text=f"0 / {len(cards)} cards")

        self.status_label.config(text="Processing...")
        self.set_processing_controls(True)

        bleed_mode = "mirror"
        command = [
            str(PYTHON_EXECUTABLE),
            "-u",
            str(PROCESSOR),
            "--bleed-mode",
            bleed_mode,
        ]
        self.log("Starting card processor...")
        self.log(f"Processing {len(cards)} cards.")
        self.log("Upscaler: 2x Lanczos")
        self.log(f"Full-art bleed: {bleed_mode}")

        thread = threading.Thread(
            target=self.run_processor, args=(command,), daemon=True
        )
        thread.start()

    def run_processor(self, command):

        try:
            self.process = subprocess.Popen(
                command,
                cwd=str(BASE_DIR),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )

            for line in self.process.stdout:
                self.log_queue.put(("log", line.rstrip()))

            return_code = self.process.wait()

            self.log_queue.put(("finished", return_code))

        except Exception as error:
            self.log_queue.put(("error", str(error)))

    def stop_processing(self):

        if self.process and self.process.poll() is None:
            self.process.terminate()
            self.status_label.config(text="Stopping...")
            self.stop_button.config(state="disabled")
            self.log("Stopping processor...")

    # --------------------------------------------------
    # LOGGING AND PROGRESS
    # --------------------------------------------------

    def log(self, message):

        self.console.config(state="normal")
        self.console.insert("end", message + "\n")
        self.console.see("end")
        self.console.config(state="disabled")

    def process_log_queue(self):

        try:
            while True:
                event, value = self.log_queue.get_nowait()

                if event == "log":
                    self.track_generated_file(value)
                    if value.startswith("[[progress]] "):
                        try:
                            progress_text = value.removeprefix("[[progress]] ")
                            current_text, total_text = progress_text.split("/", maxsplit=1)
                            current = int(current_text)
                            total = int(total_text)
                        except ValueError:
                            self.log(value)
                        else:
                            self.progress["maximum"] = max(total, 1)
                            self.progress["value"] = current
                            self.progress_label.config(
                                text=f"{current} / {total} cards"
                            )
                    else:
                        self.log(value)

                elif event == "finished":
                    self.running = False
                    self.process = None

                    self.set_processing_controls(False)

                    if value == 0:
                        self.status_label.config(text="Completed")
                        self.log("Processing completed successfully.")
                    else:
                        self.status_label.config(text="Stopped / Failed")
                        self.log(f"Processor exited with code {value}.")

                elif event == "error":
                    self.running = False
                    self.process = None

                    self.set_processing_controls(False)

                    self.status_label.config(text="Error")
                    self.log(f"ERROR: {value}")

                if event in ("finished", "error"):
                    if self.generated_files:
                        self.show_generated_gallery()
                    elif event == "finished" and value == 0:
                        self.log("No new upscaled files were generated.")

        except queue.Empty:
            pass

        self.root.after(100, self.process_log_queue)

    # --------------------------------------------------
    # FILE SYSTEM
    # --------------------------------------------------

    def delete_generated_outputs(self):
        directories = (OUTPUT_DIRS["Formatted"], OUTPUT_DIRS["Upscaled cards"])
        files = set()
        try:
            for directory in directories:
                if directory.is_dir():
                    files.update(
                        path for path in directory.rglob("*.png") if path.is_file()
                    )
        except OSError as error:
            messagebox.showerror(
                "Could not scan output folders", str(error), parent=self.root
            )
            return

        files = sorted(files)
        if not files:
            messagebox.showinfo(
                "No generated outputs",
                "No formatted or upscaled PNG files were found.",
                parent=self.root,
            )
            return

        confirmed = messagebox.askyesno(
            "Delete generated outputs",
            f"Delete all {len(files)} PNG files in the formatted and upscaled "
            "output folders?\n\nThe source image cache will not be deleted.",
            parent=self.root,
        )
        if not confirmed:
            return

        failures = []
        deleted = 0
        for path in files:
            try:
                path.unlink()
            except OSError as error:
                failures.append((path, error))
            else:
                deleted += 1
                if path in self.generated_files:
                    self.generated_files.remove(path)

        if self.gallery_window is not None and self.gallery_window.winfo_exists():
            self.close_generated_gallery()

        self.log(f"Deleted {deleted} generated output files.")
        if failures:
            for path, error in failures:
                self.log(f"Could not delete {path}: {error}")
            details = "\n".join(
                f"{path}: {error}" for path, error in failures[:5]
            )
            if len(failures) > 5:
                details += f"\n...and {len(failures) - 5} more."
            messagebox.showerror(
                "Could not delete all outputs",
                f"Deleted {deleted} of {len(files)} files.\n\n{details}",
                parent=self.root,
            )
        else:
            messagebox.showinfo(
                "Generated outputs deleted",
                f"Deleted {deleted} formatted and upscaled PNG files.",
                parent=self.root,
            )

    def track_generated_file(self, message):
        marker = "Upscaled image saved to "
        if marker not in message:
            return

        output_path = Path(message.partition(marker)[2].strip())
        if not output_path.is_absolute():
            output_path = BASE_DIR / output_path
        if output_path not in self.generated_files:
            self.generated_files.append(output_path)

    def show_generated_gallery(self):
        files = []
        for path in self.generated_files:
            if path.is_file():
                files.append(path)
            else:
                self.log(f"Generated image not found: {path}")

        if not files:
            return

        if self.gallery_window is not None and self.gallery_window.winfo_exists():
            self.close_generated_gallery()

        window = tk.Toplevel(self.root)
        self.gallery_window = window
        self.gallery_photos = []
        window.title("Generated upscaled cards")
        window.geometry("1000x720")
        window.minsize(760, 520)
        window.configure(background="#1d222a")
        window.protocol("WM_DELETE_WINDOW", self.close_generated_gallery)

        heading = ttk.Frame(window, padding=(18, 14))
        heading.pack(fill="x")
        ttk.Label(
            heading, text="Generated upscaled cards", style="Header.TLabel"
        ).pack(anchor="w")
        ttk.Label(
            heading,
            text=f"{len(files)} images generated. Select Open file to view an image.",
            style="Muted.TLabel",
        ).pack(anchor="w", pady=(4, 0))

        container = ttk.Frame(window, padding=(12, 0, 12, 12))
        container.pack(fill="both", expand=True)
        canvas = tk.Canvas(
            container, background="#1d222a", highlightthickness=0
        )
        scrollbar = ttk.Scrollbar(
            container, orient="vertical", command=canvas.yview
        )
        canvas.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)

        grid = ttk.Frame(canvas)
        grid_window = canvas.create_window((0, 0), window=grid, anchor="nw")
        grid.bind(
            "<Configure>",
            lambda _event: canvas.configure(scrollregion=canvas.bbox("all")),
        )
        canvas.bind(
            "<Configure>",
            lambda event: canvas.itemconfigure(grid_window, width=event.width),
        )

        for index, path in enumerate(files):
            tile = ttk.Frame(grid, style="Panel.TFrame", padding=10)
            tile.grid(
                row=index // 4,
                column=index % 4,
                padx=8,
                pady=8,
                sticky="n",
            )

            try:
                with Image.open(path) as image:
                    thumbnail = image.copy()
                if thumbnail.mode not in ("RGB", "RGBA"):
                    thumbnail = thumbnail.convert("RGB")
                thumbnail.thumbnail((180, 250), Image.Resampling.LANCZOS)
                photo = ImageTk.PhotoImage(thumbnail, master=window)
            except (OSError, tk.TclError) as error:
                self.log(f"Could not preview {path}: {error}")
                ttk.Label(
                    tile, text="Preview unavailable", style="PanelMuted.TLabel"
                ).pack(pady=(0, 8))
            else:
                self.gallery_photos.append(photo)
                ttk.Label(tile, image=photo, background="#272e38").pack(
                    pady=(0, 8)
                )

            title = self.title_for_image(path)
            ttk.Label(
                tile,
                text=title,
                style="Panel.TLabel",
                justify="center",
                anchor="center",
                wraplength=190,
            ).pack(fill="x", pady=(0, 8))
            ttk.Button(
                tile,
                text="Open file",
                command=lambda image_path=path: self.open_file(image_path),
            ).pack()

    @staticmethod
    def title_for_image(path):
        name = path.stem.removesuffix("_upscaled")
        title = name.split("#", maxsplit=1)[0].strip() or name
        face = path.parent.name.lower()
        if face in ("front", "back"):
            title = f"{title} ({face.title()} face)"
        return title

    def close_generated_gallery(self):
        if self.gallery_window is not None and self.gallery_window.winfo_exists():
            self.gallery_window.destroy()
        self.gallery_window = None
        self.gallery_photos.clear()

    def open_folder(self, path):

        try:
            path.mkdir(parents=True, exist_ok=True)

            if sys.platform == "darwin":
                subprocess.Popen(["open", str(path)])
            elif os.name == "nt":
                os.startfile(str(path))
            else:
                subprocess.Popen(["xdg-open", str(path)])
        except OSError as error:
            messagebox.showerror("Could not open folder", str(error))

    def open_file(self, path):
        try:
            if sys.platform == "darwin":
                subprocess.Popen(["open", str(path)])
            elif os.name == "nt":
                os.startfile(str(path))
            else:
                subprocess.Popen(["xdg-open", str(path)])
        except OSError as error:
            messagebox.showerror("Could not open file", str(error))


# --------------------------------------------------
# START APPLICATION
# --------------------------------------------------

if __name__ == "__main__":
    root = tk.Tk()
    root.withdraw()

    if CONFIG_PATH.exists():
        try:
            path_config = load_path_config()
            apply_path_config(path_config)
        except (OSError, ValueError) as error:
            messagebox.showerror(
                "Invalid setup configuration",
                f"{error}\n\nDelete this file to run setup again:\n{CONFIG_PATH}",
                parent=root,
            )
            root.destroy()
            raise SystemExit(1)
    else:
        wizard = SetupWizard(root)
        root.wait_window(wizard)
        if wizard.saved_config is None:
            root.destroy()
            raise SystemExit(0)
        try:
            apply_path_config(wizard.saved_config)
        except (OSError, ValueError) as error:
            messagebox.showerror("Setup could not be loaded", str(error), parent=root)
            root.destroy()
            raise SystemExit(1)

    root.deiconify()
    app = MTGProcessorGUI(root)
    root.mainloop()
