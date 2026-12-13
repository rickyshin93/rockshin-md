package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/rickyshin93/rockshin-md/locales"
)

// Settings are the user's preferences, shared by every window.
type Settings struct {
	FontSize  int `json:"fontSize"`  // of the text, in pixels
	LineWidth int `json:"lineWidth"` // of the text column, in pixels; 0 fills the window
	// Theme names the colors and fonts: default, paper, graphite or mist.
	Theme string `json:"theme"`
	// Appearance is system, light or dark, for the themes that have both.
	Appearance string `json:"appearance"`
	// Autosave saves documents as the user goes; without it they are saved on Cmd+S and asked about on closing.
	Autosave bool `json:"autosave"`
	// ImageDir is the folder next to a document that its pasted images go to.
	ImageDir   string `json:"imageDir"`
	Spellcheck bool   `json:"spellcheck"`
	Focus      bool   `json:"focus"`
	Typewriter bool   `json:"typewriter"`
}

var defaultSettings = Settings{FontSize: 16, LineWidth: 860, Theme: "default", Appearance: "system", Autosave: true, ImageDir: "assets"}

// The themes that are of one appearance, whatever the system's.
var themeSource = map[string]mygo.ThemeSource{"paper": mygo.ThemeLight, "graphite": mygo.ThemeDark}

// normalize makes settings read from a file or sent by a page safe to use.
func (s Settings) normalize() Settings {
	s.FontSize = max(12, min(s.FontSize, 28))
	if s.LineWidth != 0 {
		s.LineWidth = max(480, min(s.LineWidth, 1600))
	}
	if s.Theme != "paper" && s.Theme != "graphite" && s.Theme != "mist" {
		s.Theme = "default"
	}
	if s.Appearance != "light" && s.Appearance != "dark" {
		s.Appearance = "system"
	}
	// Images stay under the document's folder.
	dir := filepath.ToSlash(filepath.Clean(strings.TrimSpace(s.ImageDir)))
	if dir == "." || dir == "" || filepath.IsAbs(dir) || dir == ".." || strings.HasPrefix(dir, "../") {
		dir = "assets"
	}
	s.ImageDir = dir
	return s
}

func loadSettings(file string) Settings {
	s := defaultSettings
	if b, err := os.ReadFile(file); err == nil {
		json.Unmarshal(b, &s)
	}
	return s.normalize()
}

func (s Settings) source() mygo.ThemeSource {
	if src, ok := themeSource[s.Theme]; ok {
		return src
	}
	return mygo.ThemeSource(s.Appearance)
}

// Changed tells every window the settings.
var Changed = mygo.NewEvent[Settings]("settings")

// LanguageChanged reports the selected language, including when the effective locale stays the same.
var LanguageChanged = mygo.NewEvent[string]("language")

// Language returns the choice saved by MyGo. An empty choice follows the system.
func (h *Host) Language() string { return mygo.App.ChosenLocale() }

// SetLanguage changes the shared application language.
func (h *Host) SetLanguage(language string) error {
	switch language {
	case "", "en", "zh-Hans":
	default:
		return errors.New(locales.InvalidLanguage())
	}
	h.mu.Lock()
	wins := append([]*mygo.Window(nil), h.order...)
	h.mu.Unlock()
	mygo.RunOnMain(func() {
		mygo.App.SetLocale(language)
		for _, win := range wins {
			LanguageChanged.Emit(win, language)
		}
	})
	return nil
}

// GetSettings returns the preferences.
func (h *Host) GetSettings() Settings {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.settings
}

// SetSettings changes the preferences, for every window and the next run.
func (h *Host) SetSettings(s Settings) error {
	h.saveSettings.Lock()
	defer h.saveSettings.Unlock()
	s = s.normalize()
	b, _ := json.MarshalIndent(s, "", "  ")
	if err := writeFile(h.settingsFile, string(b)); err != nil {
		return err
	}
	h.mu.Lock()
	resume := !h.settings.Autosave && s.Autosave
	h.settings = s
	var pending []int
	if resume {
		for _, t := range h.wins {
			pending = append(pending, t.ids...)
		}
	}
	wins := append([]*mygo.Window(nil), h.order...)
	h.mu.Unlock()
	for _, id := range pending {
		if d, ok := h.store.Get(id); ok && d.Edited && d.Path != "" {
			h.touch(id)
		}
	}
	if source := s.source(); source != mygo.Theme.Source() {
		mygo.Theme.SetSource(source)
	}
	for _, win := range wins {
		Changed.Emit(win, s)
	}
	return nil
}

// CustomCSS returns the user's own style sheet, which pages add to theirs.
func (h *Host) CustomCSS() string {
	b, _ := os.ReadFile(h.cssFile)
	return string(b)
}

// EditCustomCSS opens the user's style sheet in their editor, made with a hint of what goes there.
func (h *Host) EditCustomCSS() error {
	if _, err := os.Stat(h.cssFile); err != nil {
		hint := "/* " + locales.CustomCssHint() + "\n:root { --accent: #d6336c; --sans: \"Source Han Serif SC\", serif; }\n.cm-h1 { text-align: center; }\n*/\n"
		if err := os.WriteFile(h.cssFile, []byte(hint), 0o644); err != nil {
			return err
		}
	}
	return mygo.Shell.OpenPath(h.cssFile)
}
