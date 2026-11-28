//go:build darwin && cgo

package windowchrome

/*
#cgo LDFLAGS: -framework Cocoa -framework QuartzCore
#include <stdint.h>
void newmarkdown_responsive_resize(uintptr_t handle);
void newmarkdown_traffic_lights(uintptr_t handle, double *out);
*/
import "C"

// ResponsiveResize makes a window's animated resizes, as zooming by a
// double click on the title bar is, lay the page out at every step. Call
// it on the main thread with the window's NSWindow.
func ResponsiveResize(handle uintptr) { C.newmarkdown_responsive_resize(C.uintptr_t(handle)) }

// TrafficLights returns the box around a window's close, minimize and zoom
// buttons, measured from the window's top left corner. Call it on the main
// thread.
func TrafficLights(handle uintptr) (left, top, right, bottom float64) {
	var out [4]C.double
	C.newmarkdown_traffic_lights(C.uintptr_t(handle), &out[0])
	return float64(out[0]), float64(out[1]), float64(out[2]), float64(out[3])
}
