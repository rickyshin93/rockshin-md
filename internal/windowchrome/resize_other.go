//go:build !darwin || !cgo

package windowchrome

// ResponsiveResize does nothing where the system resizes windows in steps
// the page follows, and in a macOS build without cgo, which zooms as AppKit does.
func ResponsiveResize(handle uintptr) {}

// TrafficLights is known on macOS only.
func TrafficLights(handle uintptr) (left, top, right, bottom float64) { return }
