//go:build !linux || !amd64

package main

import "github.com/gin-gonic/gin"

func superviseExecutions() {}

func installedExecution() gin.HandlerFunc {
	return func(c *gin.Context) { c.Status(503) }
}
